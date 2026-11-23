import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { podcastScriptHash } from '@lms/course-schema';
import { assertDisposableDatabaseUrl, createDb, newId, runMigrations, seed, media, podcastVideo, schema, type Database } from '@lms/db';
import { ElevenLabsError, HeyGenError, estimatePodcastCost, mediaConfigFromEnv, mediaPriceTable, splitPodcastVideoParts, type HeyGenCinematicInput, type HeyGenCreateInput, type MediaProviderConfig } from '@lms/media';
import { createHash } from 'node:crypto';
import { generateTestClip, runFfmpeg } from '@lms/media/compose';
import {
  pollGeneratingPodcastVideoJobs,
  processPodcastVideoJob,
  PODCAST_VIDEO_SIM_WORKER_REAL_JOB,
  type AvatarVideoClient,
  type DialogueTimestampsClient,
  type ProcessPodcastVideoOptions,
} from '../src/podcast-video';

const TEST_URL = process.env.TEST_DATABASE_URL ?? 'postgres://localhost:5432/lms_cursos_test';
let db: Database;
let close: () => Promise<void>;
let userId: string;
let workspaceId: string;
let clip: Uint8Array;
let toneDir: string;
const tones = new Map<string, Uint8Array>();

/** Configuração "real" só para o teste: os clientes são sempre os falsos abaixo (nenhum fornecedor é chamado). */
const REAL: MediaProviderConfig = { ...mediaConfigFromEnv({}), simulation: false, mode: 'real', paidAllowed: true, elevenLabsApiKey: 'chave-falsa-de-teste', heygenApiKey: 'chave-falsa-de-teste' };
const DEMO: MediaProviderConfig = mediaConfigFromEnv({});

beforeAll(async () => {
  assertDisposableDatabaseUrl(TEST_URL);
  process.env.DATABASE_URL = TEST_URL;
  process.env.AI_PROVIDER = 'fake';
  process.env.STORAGE_PROVIDER = 'local';
  process.env.STORAGE_DIR = mkdtempSync(path.join(tmpdir(), 'lms-storage-'));
  delete process.env.HEYGEN_API_KEY;
  delete process.env.ELEVENLABS_API_KEY;
  delete process.env.ALLOW_PAID_PROVIDERS;
  delete process.env.MEDIA_PRICES_JSON;
  const conn = createDb(TEST_URL, { max: 4 });
  await conn.sql`drop schema public cascade`;
  await conn.sql`drop schema if exists drizzle cascade`;
  await conn.sql`create schema public`;
  await runMigrations(TEST_URL);
  const seeded = await seed(conn.db);
  db = conn.db;
  close = conn.close;
  userId = seeded.users['autor@demo.local']!;
  workspaceId = seeded.workspaceId;
  toneDir = mkdtempSync(path.join(tmpdir(), 'podcast-video-tone-'));
  // o "vídeo do HeyGen" baixado: clipe sintético longo o bastante para cobrir qualquer tomada destes roteiros
  clip = new Uint8Array(readFileSync(await generateTestClip({ output: path.join(toneDir, 'clipe.mp4'), seconds: 40, width: 640, height: 360 })));
}, 120_000);
afterAll(async () => {
  await close();
});

/** Tom com a frequência tirada do texto: roteiros diferentes dão áudios (e chaves de tomada) diferentes. */
async function toneOf(seconds: number, text: string): Promise<Uint8Array> {
  const freq = 150 + (parseInt(createHash('sha256').update(text).digest('hex').slice(0, 6), 16) % 400);
  const k = `${seconds}-${freq}`;
  if (!tones.has(k)) {
    const out = path.join(toneDir, `t${k}.mp3`);
    await runFfmpeg(['-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=44100:duration=${seconds}`, '-af', 'volume=0.15', '-c:a', 'libmp3lame', '-b:a', '128k', out]);
    tones.set(k, new Uint8Array(readFileSync(out)));
  }
  return tones.get(k)!;
}

/**
 * Diálogo com tempos falso: devolve um corpo JSON no formato do ElevenLabs (`audio_base64` = tom, `voice_segments`
 * coerentes com as entradas, alinhamento por caractere). `fail` decide falhas por chamada.
 */
function fakeDialogue(fail?: (n: number) => Error | null) {
  const calls: Array<{ inputs: Array<{ text: string; voice_id: string }>; modelId: string; languageCode?: string }> = [];
  const STEP = 1.6;
  const SPEAK = 1.3;
  const client: DialogueTimestampsClient = {
    async textToDialogueWithTimestampsRaw(input) {
      calls.push({ inputs: input.inputs, modelId: input.modelId, languageCode: input.languageCode });
      const e = fail?.(calls.length);
      if (e) throw e;
      const audio = await toneOf(Math.ceil(input.inputs.length * STEP + 0.4), input.inputs.map((i) => i.text).join('|'));
      const voice_segments = input.inputs.map((x, k) => ({ voice_id: x.voice_id, start_time_seconds: k * STEP, end_time_seconds: k * STEP + SPEAK, character_start_index: 0, character_end_index: x.text.length, dialogue_input_index: k }));
      const characters: string[] = [];
      const starts: number[] = [];
      const ends: number[] = [];
      input.inputs.forEach((x, k) => {
        const chars = [...x.text];
        chars.forEach((c, j) => {
          characters.push(c);
          starts.push(k * STEP + (SPEAK * j) / chars.length);
          ends.push(k * STEP + (SPEAK * (j + 1)) / chars.length);
        });
        if (k < input.inputs.length - 1) {
          characters.push(' ');
          starts.push(k * STEP + SPEAK);
          ends.push(k * STEP + SPEAK);
        }
      });
      const chars = input.inputs.reduce((n, i) => n + i.text.length, 0);
      const raw = new TextEncoder().encode(JSON.stringify({ audio_base64: Buffer.from(audio).toString('base64'), voice_segments, alignment: { characters, character_start_times_seconds: starts, character_end_times_seconds: ends } }));
      return { raw, characterCost: Math.round(chars * 0.4), requestId: `req_${calls.length}`, chars };
    },
  };
  return { client, calls };
}

/** HeyGen falso: conta envios e pedidos; `failVideo` decide quais vídeos voltam como falhos na consulta. */
function fakeHeygen(opts: { failVideo?: (videoId: string) => string | null; createFail?: (n: number) => Error | null } = {}) {
  const uploads: number[] = [];
  const avatar: HeyGenCreateInput[] = [];
  const cinematic: HeyGenCinematicInput[] = [];
  const gets: string[] = [];
  let n = 0;
  const client: AvatarVideoClient = {
    async uploadAsset(bytes) {
      uploads.push(bytes.byteLength);
      return { assetId: `ha_${uploads.length}` };
    },
    async createAvatarVideo(input) {
      avatar.push(input);
      const e = opts.createFail?.(avatar.length);
      if (e) throw e;
      return { videoId: `vid_${++n}`, status: 'pending' };
    },
    async createCinematicVideo(input) {
      cinematic.push(input);
      return { videoId: `cin_${++n}`, status: 'pending' };
    },
    async getVideo(videoId) {
      gets.push(videoId);
      const f = opts.failVideo?.(videoId);
      if (f) return { status: 'failed', failureMessage: f };
      return { status: 'completed', videoUrl: `https://heygen.invalid/${videoId}.mp4` };
    },
  };
  return { client, uploads, avatar, cinematic, gets, calls: () => uploads.length + avatar.length + cinematic.length + gets.length };
}

const download = async () => ({ bytes: clip, mime: 'video/mp4' });
const noLog = () => {};

async function newCourse(): Promise<string> {
  const id = newId('crs');
  await db.insert(schema.courses).values({ id, workspaceId, slug: `pv-${id}`, title: 'Curso do podcast em vídeo', createdBy: userId });
  return id;
}

/** Roteiro curto (6 falas alternadas). */
function shortLines(tag = '') {
  const texts = [
    'Tá, mas por onde eu começo, de verdade?',
    'Pelo que a aula mostrou: um passo de cada vez, sem pressa.',
    'Tipo meu primo, que fez assim no primeiro emprego?',
    'Isso. Ele anotou o que aprendia e mostrou na entrevista.',
    'E se eu não tiver experiência nenhuma?',
    'Aí você mostra o que já fez na escola, no bairro, em casa.',
  ];
  return texts.map((t, i) => ({ id: `f${i + 1}`, quem: (i % 2 ? 'A' : 'B') as 'A' | 'B', texto: `${t}${tag}` }));
}

interface JobOpts {
  lines: ReturnType<typeof shortLines>;
  simulated?: boolean;
  wide?: 'split' | 'bank' | 'none';
  method?: 'tracks' | 'clips';
  maxChars?: number;
  courseId?: string;
  realA?: { captureId?: string };
}

/** A produção criada como a rota faria (partes planejadas com a chave do pedido com tempos, primeira aprovação). */
async function createJob(o: JobOpts) {
  const courseId = o.courseId ?? (await newCourse());
  const voices = { A: 'voz_a', B: 'voz_b' };
  const parts = splitPodcastVideoParts(o.lines, voices, { maxChars: o.maxChars ?? 2000, modelId: 'eleven_v4' });
  const reuse = await podcastVideo.reusablePodcastVideoParts(db, { workspaceId, keys: parts.map((p) => p.key), simulated: !!o.simulated });
  const charged = parts.filter((p) => !reuse.has(p.key)).reduce((n, p) => n + p.chars, 0);
  const total = o.lines.reduce((n, l) => n + l.texto.length, 0);
  const presenter = (side: 'A' | 'B') => ({
    templateKey: `modelo_${side}`, name: side === 'A' ? 'Ana' : 'Bruno', pronoun: (side === 'A' ? 'she' : 'he') as 'she' | 'he', voiceId: voices[side], lookId: `look_${side}`,
    real: side === 'A' && !!o.realA, ...(side === 'A' && o.realA?.captureId ? { captureId: o.realA.captureId } : {}),
  });
  return podcastVideo.createPodcastVideoJob(db, {
    workspaceId, courseId, scriptHash: podcastScriptHash(o.lines),
    input: {
      scriptHash: podcastScriptHash(o.lines), titulo: 'Conversa', pergunta: 'Sem experiência, eu tenho chance?', lines: o.lines, modelId: 'eleven_v4', outputFormat: 'mp3_44100_128',
      presenters: { A: presenter('A'), B: presenter('B') }, method: o.method ?? 'tracks', wide: o.wide ?? 'split',
      options: { reactions: true, aiNotice: true, titleCard: true, resolution: '720p' }, seed: 11, estimatedSeconds: 12, rehearsal: !!o.simulated,
    },
    parts: parts.map((p) => ({ index: p.index, key: p.key, chars: p.chars, falaIds: p.falaIds, inputs: p.inputs })),
    totalChars: total, chargedChars: charged, costEstimatedUsd: o.simulated ? 0 : estimatePodcastCost(charged).usd, simulated: !!o.simulated, approvedBy: userId,
  });
}

const get = async (id: string) => (await podcastVideo.getPodcastVideoJob(db, id))!;

async function approveVideo(id: string) {
  const j = await get(id);
  expect(j.status).toBe('awaiting_approval');
  await podcastVideo.approvePodcastVideoStage(db, id, { approvedBy: userId, usd: j.state.videoQuote!.totalUsd });
}

/** Etapa de áudio + aprovação + etapa de vídeo + consulta, com os clientes falsos. */
async function produce(id: string, o: ProcessPodcastVideoOptions) {
  await processPodcastVideoJob(id, o);
  await approveVideo(id);
  await processPodcastVideoJob(id, o);
  await pollGeneratingPodcastVideoJobs(o);
  return get(id);
}

describe('produção do podcast em vídeo no worker (clientes falsos, ffmpeg real)', () => {
  let realJobId = '';

  it('ensaio (simulado): áudio para na revisão com prévia, plano e orçamento zero; o vídeo termina sem chamar nada', async () => {
    const job = await createJob({ lines: shortLines(' ensaio'), simulated: true });
    const dialogue = fakeDialogue();
    const heygen = fakeHeygen();
    const o = { dialogue: dialogue.client, heygen: heygen.client, download, config: REAL, log: noLog };
    await processPodcastVideoJob(job.id, o);
    const waiting = await get(job.id);
    expect(waiting.lastError).toBeNull();
    expect(waiting.status).toBe('awaiting_approval');
    expect(waiting.phase).toBe('review');
    expect(waiting.state.previewAssetId).toBeTruthy();
    expect(waiting.state.cut?.shots.length).toBeGreaterThan(0);
    expect(waiting.state.takes?.length).toBeGreaterThan(0);
    expect(waiting.state.takes!.every((t) => t.status === 'planned' && t.retake === 0)).toBe(true);
    expect(waiting.state.videoQuote).toMatchObject({ videoUsd: 0, wideUsd: 0, totalUsd: 0 });
    expect(waiting.state.audio?.captionsAssetId).toBeTruthy();
    expect(waiting.costActualUsd).toBe(0);
    const preview = (await media.getAsset(db, waiting.state.previewAssetId!))!;
    expect(preview.metadata?.coursePodcastVideo).toMatchObject({ jobId: job.id, role: 'preview', simulated: true });

    await approveVideo(job.id);
    await processPodcastVideoJob(job.id, o);
    const done = await get(job.id);
    expect(done.lastError).toBeNull();
    expect(done.status).toBe('succeeded');
    expect(done.costActualUsd).toBe(0);
    const out = (await media.getAsset(db, done.outputAssetId!))!;
    expect(out.kind).toBe('video');
    expect(out.mimeType).toBe('video/mp4');
    expect(out.metadata?.coursePodcastVideo).toMatchObject({ role: 'final', simulated: true });
    expect(dialogue.calls.length).toBe(0);
    expect(heygen.calls()).toBe(0);
  }, 180_000);

  it('real com clientes falsos: corpo bruto guardado antes do MP3; cada tomada enviada uma vez com a chave certa; consulta baixa e monta', async () => {
    const job = await createJob({ lines: shortLines(' real') });
    realJobId = job.id;
    const dialogue = fakeDialogue();
    const heygen = fakeHeygen();
    const o = { dialogue: dialogue.client, heygen: heygen.client, download, config: REAL, log: noLog };
    await processPodcastVideoJob(job.id, o);
    const waiting = await get(job.id);
    expect(waiting.lastError).toBeNull();
    expect(waiting.status).toBe('awaiting_approval');
    expect(dialogue.calls.length).toBe(job.parts.length);
    expect(dialogue.calls.every((c) => c.languageCode === 'pt' && c.modelId === 'eleven_v4')).toBe(true);
    for (const p of waiting.parts) {
      const raw = (await media.getAsset(db, p.rawAssetId!))!;
      const mp3 = (await media.getAsset(db, p.assetId!))!;
      expect(raw.kind).toBe('document');
      expect(raw.mimeType).toBe('application/json');
      expect(raw.metadata?.coursePodcastVideo?.role).toBe('part_raw');
      expect(mp3.metadata?.coursePodcastVideo?.role).toBe('part');
      expect(raw.createdAt.getTime()).toBeLessThanOrEqual(mp3.createdAt.getTime());
      expect(p.segments?.length).toBeGreaterThan(0);
      expect(p.requestId).toMatch(/^req_/);
    }
    expect(waiting.creditsActual).toBe(waiting.parts.reduce((n, p) => n + (p.characterCost ?? 0), 0));
    const audioUsd = estimatePodcastCost(waiting.totalChars).usd;
    expect(waiting.costActualUsd).toBeCloseTo(audioUsd, 6);
    const takeSeconds = waiting.state.takes!.reduce((n, t) => n + (t.to - t.from), 0);
    expect(waiting.state.videoQuote!.takeSeconds).toBeCloseTo(takeSeconds, 2);
    expect(waiting.state.videoQuote!.totalUsd).toBeGreaterThan(0);

    await approveVideo(job.id);
    await processPodcastVideoJob(job.id, o);
    const generating = await get(job.id);
    expect(generating.lastError).toBeNull();
    expect(generating.phase).toBe('generating');
    const takes = generating.state.takes!;
    expect(heygen.avatar.length).toBe(takes.length);
    expect(heygen.uploads.length).toBe(takes.length);
    expect(heygen.avatar.map((r) => r.idempotencyKey)).toEqual(takes.map((t) => `${job.id}:${t.id}:0`));
    expect(heygen.avatar.every((r) => r.keepLookBackground === true && r.engine === 'avatar_iv' && r.resolution === '720p' && !!r.audioAssetId)).toBe(true);
    expect(heygen.avatar.map((r) => r.avatarId)).toEqual(takes.map((t) => `look_${t.presenter}`));
    expect(takes.every((t) => t.status === 'submitted' && t.videoId && t.submittedAt)).toBe(true);
    // processar de novo (evento repetido) não envia nada: o trabalho não está na fila
    await processPodcastVideoJob(job.id, o);
    expect(heygen.avatar.length).toBe(takes.length);

    await pollGeneratingPodcastVideoJobs(o);
    const done = await get(job.id);
    expect(done.lastError).toBeNull();
    expect(done.status).toBe('succeeded');
    expect(done.state.takes!.every((t) => t.assetId && t.status === 'completed')).toBe(true);
    const out = (await media.getAsset(db, done.outputAssetId!))!;
    expect(out.metadata?.coursePodcastVideo).toMatchObject({ role: 'final' });
    expect(out.metadata?.coursePodcastVideo?.simulated).toBeUndefined();
    expect(done.costActualUsd).toBeCloseTo(audioUsd + takeSeconds * mediaPriceTable().heygenUsdPerSecond, 5);
  }, 240_000);

  it('retomada depois de falha no meio do áudio não paga a parte já guardada (nem a interpretada de novo)', async () => {
    const job = await createJob({ lines: shortLines(' retomada'), maxChars: 120 });
    expect(job.parts.length).toBeGreaterThanOrEqual(3);
    const first = fakeDialogue((n) => (n === 3 ? new ElevenLabsError(400, 'voz recusada') : null));
    await processPodcastVideoJob(job.id, { dialogue: first.client, config: REAL, log: noLog });
    const failed = await get(job.id);
    expect(failed.status).toBe('failed');
    expect(failed.resumable).toBe(1);
    expect(first.calls.length).toBe(3);
    expect(failed.parts.filter((p) => p.assetId).length).toBe(2);
    // queda entre guardar o bruto e guardar o MP3 da parte 2: só o bruto ficou
    await podcastVideo.patchPodcastVideoPart(db, job.id, 1, { assetId: null, segments: null } as never);
    await podcastVideo.resumePodcastVideoJob(db, job.id);
    const second = fakeDialogue();
    await processPodcastVideoJob(job.id, { dialogue: second.client, config: REAL, log: noLog });
    const done = await get(job.id);
    expect(done.lastError).toBeNull();
    expect(done.status).toBe('awaiting_approval');
    // só as partes que nunca foram pagas
    expect(second.calls.length).toBe(job.parts.length - 2);
    expect(second.calls.map((c) => c.inputs[0]!.text)).not.toContain(first.calls[0]!.inputs[0]!.text);
    expect(second.calls.map((c) => c.inputs[0]!.text)).not.toContain(first.calls[1]!.inputs[0]!.text);
    expect(done.parts.every((p) => p.assetId && p.segments?.length)).toBe(true);
    await podcastVideo.cancelPodcastVideoJob(db, job.id);
  }, 180_000);

  it('erro depois do 200 no diálogo não é repetido nem retomável', async () => {
    const job = await createJob({ lines: shortLines(' pago') });
    const paid = fakeDialogue(() => new ElevenLabsError(200, 'corpo interrompido', { retryable: false }));
    await processPodcastVideoJob(job.id, { dialogue: paid.client, config: REAL, log: noLog });
    const failed = await get(job.id);
    expect(failed.status).toBe('failed');
    expect(failed.resumable).toBe(0);
    expect(failed.lastError).toMatch(/não repetimos/);
    expect(paid.calls.length).toBe(1);
    await expect(podcastVideo.resumePodcastVideoJob(db, job.id)).rejects.toThrow(/não pode ser retomada/);
  }, 60_000);

  it('cancelada antes do vídeo: nada é enviado ao HeyGen', async () => {
    const job = await createJob({ lines: shortLines(' cancela') });
    const dialogue = fakeDialogue();
    const heygen = fakeHeygen();
    const o = { dialogue: dialogue.client, heygen: heygen.client, download, config: REAL, log: noLog };
    await processPodcastVideoJob(job.id, o);
    await approveVideo(job.id);
    await podcastVideo.cancelPodcastVideoJob(db, job.id);
    await processPodcastVideoJob(job.id, o);
    await pollGeneratingPodcastVideoJobs(o);
    expect(heygen.calls()).toBe(0);
    expect((await get(job.id)).status).toBe('canceled');
  }, 180_000);

  it('tomada que falha no HeyGen: o trabalho falha retomável; retomar reenvia só ela, com retake 1', async () => {
    const job = await createJob({ lines: shortLines(' refaz') });
    const dialogue = fakeDialogue();
    const heygen = fakeHeygen({ failVideo: (id) => (id === 'vid_1' ? 'rosto não detectado' : null) });
    const o = { dialogue: dialogue.client, heygen: heygen.client, download, config: REAL, log: noLog };
    const afterPoll = await produce(job.id, o);
    expect(afterPoll.status).toBe('failed');
    expect(afterPoll.resumable).toBe(1);
    expect(afterPoll.lastError).toMatch(/rosto não detectado/);
    const bad = afterPoll.state.takes!.find((t) => t.videoId === 'vid_1')!;
    expect(bad.status).toBe('failed');
    expect(afterPoll.lastError).toContain(bad.id);
    const sentBefore = heygen.avatar.length;
    const uploadsBefore = heygen.uploads.length;

    await podcastVideo.resumePodcastVideoJob(db, job.id);
    await processPodcastVideoJob(job.id, o);
    expect(heygen.avatar.length).toBe(sentBefore + 1);
    expect(heygen.avatar.at(-1)!.idempotencyKey).toBe(`${job.id}:${bad.id}:1`);
    // o áudio da janela já estava no HeyGen: não é enviado de novo
    expect(heygen.uploads.length).toBe(uploadsBefore);
    const retaken = (await get(job.id)).state.takes!.find((t) => t.id === bad.id)!;
    expect(retaken).toMatchObject({ retake: 1, status: 'submitted' });
    expect(retaken.error).toBeNull();
    await pollGeneratingPodcastVideoJobs(o);
    const done = await get(job.id);
    expect(done.lastError).toBeNull();
    expect(done.status).toBe('succeeded');
  }, 240_000);

  it('HeyGen 429 ao pedir a tomada volta para a fila; 4xx falha retomável sem cobrança', async () => {
    const job = await createJob({ lines: shortLines(' ocupado') });
    const dialogue = fakeDialogue();
    await processPodcastVideoJob(job.id, { dialogue: dialogue.client, config: REAL, log: noLog });
    await approveVideo(job.id);
    const busy = fakeHeygen({ createFail: () => new HeyGenError(429, 'rate_limited', 'muitos pedidos') });
    await processPodcastVideoJob(job.id, { heygen: busy.client, download, config: REAL, log: noLog });
    const queued = await get(job.id);
    expect(queued.status).toBe('queued');
    expect(queued.stage).toBe('video');
    expect(queued.lastError).toMatch(/muitos pedidos/);
    await db.update(schema.coursePodcastVideoJobs).set({ updatedAt: new Date(Date.now() - 120_000) });
    const refused = fakeHeygen({ createFail: () => new HeyGenError(400, 'invalid_avatar', 'visual inválido') });
    await processPodcastVideoJob(job.id, { heygen: refused.client, download, config: REAL, log: noLog });
    const failed = await get(job.id);
    expect(failed.status).toBe('failed');
    expect(failed.resumable).toBe(1);
    expect(failed.lastError).toMatch(/visual inválido/);
    // o mesmo pedido nas duas tentativas: a mesma chave de idempotência
    expect(refused.avatar[0]!.idempotencyKey).toBe(busy.avatar[0]!.idempotencyKey);
    await podcastVideo.cancelPodcastVideoJob(db, job.id);
  }, 180_000);

  it('worker em demonstração recebendo produção real: falha retomável, nada chamado', async () => {
    const job = await createJob({ lines: shortLines(' demo') });
    const dialogue = fakeDialogue();
    const heygen = fakeHeygen();
    await processPodcastVideoJob(job.id, { dialogue: dialogue.client, heygen: heygen.client, download, config: DEMO, log: noLog });
    const failed = await get(job.id);
    expect(failed.status).toBe('failed');
    expect(failed.lastError).toBe(PODCAST_VIDEO_SIM_WORKER_REAL_JOB);
    expect(failed.resumable).toBe(1);
    expect(dialogue.calls.length).toBe(0);
    expect(heygen.calls()).toBe(0);
    await podcastVideo.cancelPodcastVideoJob(db, job.id);
  });

  it('remontagem: outro plano de cortes com as mesmas tomadas, sem cliente chamado', async () => {
    const before = await get(realJobId);
    expect(before.status).toBe('succeeded');
    await podcastVideo.requestPodcastVideoEdit(db, realJobId, { seed: 99, options: { reactions: false } });
    const dialogue = fakeDialogue();
    const heygen = fakeHeygen();
    await processPodcastVideoJob(realJobId, { dialogue: dialogue.client, heygen: heygen.client, download, config: REAL, log: noLog });
    const done = await get(realJobId);
    expect(done.lastError).toBeNull();
    expect(done.status).toBe('succeeded');
    expect(done.state.edits).toBe(1);
    expect(done.state.cut!.seed).toBe(99);
    expect(done.state.takes!.map((t) => t.assetId)).toEqual(before.state.takes!.map((t) => t.assetId));
    expect(done.outputAssetId).not.toBe(before.outputAssetId);
    // nada novo foi pago
    expect(done.costActualUsd).toBeCloseTo(before.costActualUsd!, 6);
    expect(dialogue.calls.length).toBe(0);
    expect(heygen.calls()).toBe(0);
  }, 180_000);

  it('aberto com clipe da dupla: pedido uma vez e reaproveitado num segundo trabalho', async () => {
    const lines = shortLines(' dupla');
    const job = await createJob({ lines, wide: 'bank' });
    const dialogue = fakeDialogue();
    const heygen = fakeHeygen();
    const o = { dialogue: dialogue.client, heygen: heygen.client, download, config: REAL, log: noLog };
    const done = await produce(job.id, o);
    expect(done.lastError).toBeNull();
    expect(done.status).toBe('succeeded');
    expect(heygen.cinematic.length).toBe(1);
    expect(heygen.cinematic[0]).toMatchObject({ lookIds: ['look_A', 'look_B'], model: 'seedance_2', resolution: '720p' });
    expect(heygen.cinematic[0]!.idempotencyKey).toBe(`${job.id}:aberto-0:0`);
    expect(done.state.wideClips![0]).toMatchObject({ status: 'completed' });
    const wideAsset = done.state.wideClips![0]!.assetId!;
    expect((await media.getAsset(db, wideAsset))!.metadata?.coursePodcastVideo?.role).toBe('wide');

    const again = await createJob({ lines, wide: 'bank' });
    const d2 = fakeDialogue();
    const h2 = fakeHeygen();
    const o2 = { dialogue: d2.client, heygen: h2.client, download, config: REAL, log: noLog };
    await processPodcastVideoJob(again.id, o2);
    const waiting = await get(again.id);
    expect(waiting.lastError).toBeNull();
    expect(d2.calls.length).toBe(0);
    expect(waiting.parts.every((p) => p.reusedFrom === job.id)).toBe(true);
    expect(waiting.state.wideClips![0]).toMatchObject({ assetId: wideAsset, reusedFrom: job.id });
    expect(waiting.state.videoQuote!.wideBankSeconds).toBe(0);
    await approveVideo(again.id);
    await processPodcastVideoJob(again.id, o2);
    await pollGeneratingPodcastVideoJobs(o2);
    const done2 = await get(again.id);
    expect(done2.lastError).toBeNull();
    expect(done2.status).toBe('succeeded');
    expect(h2.cinematic.length).toBe(0);
  }, 300_000);

  it('apresentador real sem a captura registrada: nada é gravado nem enviado, falha retomável com a explicação', async () => {
    const job = await createJob({ lines: shortLines(' real-ausente'), realA: { captureId: 'pcap_que_nao_existe' } });
    const dialogue = fakeDialogue();
    const heygen = fakeHeygen();
    const o = { dialogue: dialogue.client, heygen: heygen.client, download, config: REAL, log: noLog };
    // a voz clonada também é da pessoa: sem a autorização, nem o áudio é gravado
    await processPodcastVideoJob(job.id, o);
    const failed = await get(job.id);
    expect(failed.status).toBe('failed');
    expect(failed.resumable).toBe(1);
    expect(failed.lastError).toMatch(/autorização do apresentador real/);
    expect(dialogue.calls.length).toBe(0);
    expect(heygen.calls()).toBe(0);
    await podcastVideo.cancelPodcastVideoJob(db, job.id);
  }, 180_000);
});
