import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { estimatePodcastSeconds, podcastAudioState, podcastChars, podcastScriptHash, withPodcastApproval, type PodcastLine } from '@lms/course-schema';
import { assertDisposableDatabaseUrl, createDb, runMigrations, seed, authoring, agent, media, podcast, type Database } from '@lms/db';
import { ElevenLabsError, estimatePodcastCost, mediaConfigFromEnv, splitPodcastParts, type MediaProviderConfig } from '@lms/media';
import { generateToneMp3 } from '@lms/media/compose';
import { processAgentRun } from '../src/agent';
import { processPodcastJob, PODCAST_SIM_WORKER_REAL_JOB, type DialogueClient } from '../src/podcast';

const TEST_URL = process.env.TEST_DATABASE_URL ?? 'postgres://localhost:5432/lms_cursos_test';
let db: Database;
let close: () => Promise<void>;
let userId: string;
let workspaceId: string;
let courseId: string;
let tone: Uint8Array;

/** Configuração "real" só para o teste: o cliente do ElevenLabs é sempre o falso abaixo (nenhum fornecedor é chamado). */
const REAL: MediaProviderConfig = { ...mediaConfigFromEnv({}), simulation: false, mode: 'real', paidAllowed: true, elevenLabsApiKey: 'chave-falsa-de-teste' };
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
  courseId = seeded.courseId;
  const dir = mkdtempSync(path.join(tmpdir(), 'podcast-tone-'));
  tone = new Uint8Array(readFileSync(await generateToneMp3(path.join(dir, 't.mp3'), 1)));
}, 60_000);
afterAll(async () => {
  await close();
});

/** Cliente falso do Text to Dialogue: conta os pedidos e devolve um tom de 1 s. `fail` decide falhas por chamada. */
function fakeClient(fail?: (n: number) => Error | null) {
  const calls: Array<{ inputs: Array<{ text: string; voice_id: string }>; modelId: string }> = [];
  const client: DialogueClient = {
    async textToDialogue(input) {
      calls.push({ inputs: input.inputs, modelId: input.modelId });
      const e = fail?.(calls.length);
      if (e) throw e;
      return { bytes: tone, characterCost: Math.round(input.inputs.reduce((n, i) => n + i.text.length, 0) * 0.4), requestId: `req_${calls.length}` };
    },
  };
  return { client, calls };
}

/** Roteiro longo o bastante para dar 3 partes (cerca de 4.500 caracteres). */
function longLines(tag = ''): PodcastLine[] {
  const out: PodcastLine[] = [];
  for (let i = 0; i < 30; i++) out.push({ id: `f${i + 1}`, quem: i % 2 ? 'B' : 'A', tipo: i === 1 ? 'exemplo_novo' : 'conversa', aulaId: null, texto: `Fala ${i + 1}${tag}: ${'tá, faz sentido pensar nisso com calma, né? '.repeat(3)}`.slice(0, 150) });
  return out;
}

/** Roteiro aprovado no rascunho e a gravação criada como a rota faria (partes planejadas, orçamento, quem aprovou). */
async function approvedJob(lines: PodcastLine[], opts: { simulated?: boolean } = {}) {
  const d = (await authoring.getDraft(db, courseId))!;
  const doc = structuredClone(d.document);
  doc.extras = { ...(doc.extras ?? {}), podcast: { options: { enabled: true, length: 'completo' }, script: { titulo: 'Conversa', blocos: [], lines, warnings: [] } } };
  const approved = withPodcastApproval(doc, { userId });
  await authoring.saveDraft(db, { courseId, document: approved, expectedRevision: d.revision, userId });
  const voices = { A: 'voz_do_curso', B: 'voz_dois' };
  const parts = splitPodcastParts(lines, voices);
  const reuse = await podcast.reusablePodcastParts(db, { workspaceId, keys: parts.map((p) => p.key), simulated: !!opts.simulated });
  const charged = parts.filter((p) => !reuse.has(p.key)).reduce((n, p) => n + p.chars, 0);
  const cost = estimatePodcastCost(charged);
  const total = podcastChars(lines);
  return podcast.createPodcastJob(db, {
    workspaceId, courseId, scriptHash: podcastScriptHash(lines),
    input: { scriptHash: podcastScriptHash(lines), modelId: 'eleven_v4', outputFormat: 'mp3_44100_128', voices, lines: lines.map((l) => ({ id: l.id, quem: l.quem, texto: l.texto })), estimatedSeconds: estimatePodcastSeconds(total) },
    parts: parts.map((p) => ({ index: p.index, key: p.key, chars: p.chars, falaIds: p.falaIds, inputs: p.inputs })),
    totalChars: total, chargedChars: charged, costEstimatedUsd: cost.usd, creditsEstimated: cost.credits, simulated: !!opts.simulated, approvedBy: userId,
  });
}

describe('tarefa podcast_script no worker (modelo de demonstração, banco real)', () => {
  it('com o podcast desligado, falha sem chamar nada', async () => {
    const run = await agent.createRun(db, { workspaceId, courseId, task: 'podcast_script', lessonId: null, provider: 'fake', model: 'fake-deterministic', instructionsVersion: 'pending', input: {}, createdBy: userId });
    await processAgentRun(run.id);
    const done = (await agent.getRun(db, run.id))!;
    expect(done.status).toBe('failed');
    expect(done.error).toMatch(/desligado/);
  });

  it('ligado: gera a proposta (roteiro conferido) e aplicar leva o roteiro para a revisão', async () => {
    const d = (await authoring.getDraft(db, courseId))!;
    const doc = structuredClone(d.document);
    doc.extras = { ...(doc.extras ?? {}), podcast: { options: { enabled: true, length: 'curto', exampleContexts: 'loja de bairro', question: 'Sem experiência, eu tenho chance?' } } };
    await authoring.saveDraft(db, { courseId, document: doc, expectedRevision: d.revision, userId });
    const run = await agent.createRun(db, { workspaceId, courseId, task: 'podcast_script', lessonId: null, provider: 'fake', model: 'fake-deterministic', instructionsVersion: 'pending', input: {}, createdBy: userId });
    await processAgentRun(run.id);
    const done = (await agent.getRun(db, run.id))!;
    expect(done.error).toBeNull();
    expect(done.status).toBe('succeeded');
    expect(done.instructionsVersion).toMatch(/^podcast_script@/);
    const proposal = (await agent.getProposal(db, done.proposalId!))!;
    expect(proposal.kind).toBe('podcast_script');
    const payload = proposal.payload as { script: { lines: PodcastLine[]; length: string; pergunta?: string; warnings: unknown[] } };
    expect(payload.script.length).toBe('curto');
    // um episódio em torno da pergunta do autor, sem aviso das regras (formato novo)
    expect(payload.script.pergunta).toBe('Sem experiência, eu tenho chance?');
    expect(payload.script.warnings).toEqual([]);
    expect(payload.script.lines.some((l) => l.tipo === 'recapitulacao')).toBe(false);
    expect(payload.script.lines.length).toBeGreaterThan(3);
    const before = (await authoring.getDraft(db, courseId))!;
    await agent.applyProposal(db, { proposalId: proposal.id, userId, expectedRevision: before.revision });
    const after = (await authoring.getDraft(db, courseId))!;
    expect(after.document.extras?.podcast?.script?.lines).toEqual(payload.script.lines);
    expect(after.document.extras?.podcast?.script?.approval).toBeUndefined();
    expect(after.document.extras?.podcast?.options.exampleContexts).toBe('loja de bairro');
    expect(after.document.extras?.podcast?.script?.pergunta).toBe('Sem experiência, eu tenho chance?');
  });
});

describe('gravação do podcast no worker (cliente falso do ElevenLabs, ffmpeg real)', () => {
  it('grava as partes na ordem, emenda, guarda o MP3, grava o custo real e anexa ao rascunho', async () => {
    const lines = longLines();
    const job = await approvedJob(lines);
    expect(job.parts.length).toBe(3);
    const { client, calls } = fakeClient();
    await processPodcastJob(job.id, { client, config: REAL, log: () => {} });
    const done = (await podcast.getPodcastJob(db, job.id))!;
    expect(done.lastError).toBeNull();
    expect(done.status).toBe('succeeded');
    expect(calls.length).toBe(3);
    expect(calls.every((c) => c.modelId === 'eleven_v4')).toBe(true);
    expect(calls.every((c) => c.inputs.reduce((n, i) => n + i.text.length, 0) <= 2000)).toBe(true);
    expect(calls[0]!.inputs[0]!.voice_id).toBe('voz_do_curso');
    expect(done.creditsActual).toBe(done.parts.reduce((n, p) => n + (p.characterCost ?? 0), 0));
    expect(done.costActualUsd).toBeCloseTo(estimatePodcastCost(done.totalChars).usd, 6);
    expect(done.durationSeconds).toBeGreaterThan(2.5);
    const asset = (await media.getAsset(db, done.outputAssetId!))!;
    expect(asset.kind).toBe('audio');
    expect(asset.mimeType).toBe('audio/mpeg');
    expect(asset.metadata?.coursePodcast).toMatchObject({ courseId, jobId: job.id, role: 'final' });
    const draft = (await authoring.getDraft(db, courseId))!;
    const p = draft.document.extras!.podcast!;
    expect(p.audio).toMatchObject({ assetId: asset.id, jobId: job.id, simulated: false, scriptHash: podcastScriptHash(lines), model: 'eleven_v4' });
    expect(p.audio!.parts.flatMap((x) => x.falaIds)).toEqual(lines.map((l) => l.id));
    expect(podcastAudioState(p)).toBe('current');
  }, 60_000);

  it('a mesma gravação de novo reaproveita todas as partes: nenhum pedido pago', async () => {
    const job = await approvedJob(longLines());
    expect(job.chargedChars).toBe(0);
    const { client, calls } = fakeClient();
    await processPodcastJob(job.id, { client, config: REAL, log: () => {} });
    const done = (await podcast.getPodcastJob(db, job.id))!;
    expect(done.status).toBe('succeeded');
    expect(calls.length).toBe(0);
    expect(done.parts.every((p) => p.reusedFrom)).toBe(true);
    expect(done.costActualUsd).toBe(0);
    expect(done.creditsActual).toBeNull();
  }, 60_000);

  it('recusa no meio: as partes já guardadas ficam; retomar paga só o que faltava', async () => {
    const lines = longLines(' v2');
    const job = await approvedJob(lines);
    const first = fakeClient((n) => (n === 2 ? new ElevenLabsError(400, 'voz recusada') : null));
    await processPodcastJob(job.id, { client: first.client, config: REAL, log: () => {} });
    const failed = (await podcast.getPodcastJob(db, job.id))!;
    expect(failed.status).toBe('failed');
    expect(failed.resumable).toBe(1);
    expect(failed.parts.filter((p) => p.assetId).length).toBe(1);
    expect(first.calls.length).toBe(2);
    await podcast.resumePodcastJob(db, job.id);
    const second = fakeClient();
    await processPodcastJob(job.id, { client: second.client, config: REAL, log: () => {} });
    const done = (await podcast.getPodcastJob(db, job.id))!;
    expect(done.status).toBe('succeeded');
    // a parte 1 não foi paga de novo
    expect(second.calls.length).toBe(2);
    expect(second.calls.map((c) => c.inputs[0]!.text)).not.toContain(first.calls[0]!.inputs[0]!.text);
  }, 60_000);

  it('429 antes de cobrar volta para a fila; erro depois do 200 não é repetido nem retomável', async () => {
    const job = await approvedJob(longLines(' v3'));
    const busy = fakeClient(() => new ElevenLabsError(429, 'muitos pedidos'));
    await processPodcastJob(job.id, { client: busy.client, config: REAL, log: () => {} });
    const queued = (await podcast.getPodcastJob(db, job.id))!;
    expect(queued.status).toBe('queued');
    expect(queued.lastError).toMatch(/muitos pedidos/);
    // a espera da nova tentativa ainda não venceu: nada acontece
    await processPodcastJob(job.id, { client: busy.client, config: REAL, log: () => {} });
    expect(busy.calls.length).toBe(1);
    await db.update((await import('@lms/db')).schema.coursePodcastJobs).set({ updatedAt: new Date(Date.now() - 120_000) });
    const paid = fakeClient(() => new ElevenLabsError(200, 'corpo interrompido', { retryable: false }));
    await processPodcastJob(job.id, { client: paid.client, config: REAL, log: () => {} });
    const failed = (await podcast.getPodcastJob(db, job.id))!;
    expect(failed.status).toBe('failed');
    expect(failed.resumable).toBe(0);
    expect(failed.lastError).toMatch(/não repetimos/);
    await expect(podcast.resumePodcastJob(db, job.id)).rejects.toThrow(/não pode ser retomada/);
  }, 60_000);

  it('cancelada antes de começar: nada é pedido', async () => {
    const job = await approvedJob(longLines(' v4'));
    await podcast.cancelPodcastJob(db, job.id);
    const { client, calls } = fakeClient();
    await processPodcastJob(job.id, { client, config: REAL, log: () => {} });
    expect(calls.length).toBe(0);
    expect((await podcast.getPodcastJob(db, job.id))!.status).toBe('canceled');
  });

  it('modo de demonstração: nada é chamado; silêncio com a duração estimada, marcado como simulado', async () => {
    const lines = longLines(' demo');
    const job = await approvedJob(lines, { simulated: true });
    const { client, calls } = fakeClient();
    await processPodcastJob(job.id, { client, config: DEMO, log: () => {} });
    const done = (await podcast.getPodcastJob(db, job.id))!;
    expect(done.status).toBe('succeeded');
    expect(calls.length).toBe(0);
    expect(done.costActualUsd).toBe(0);
    expect(Math.round(done.durationSeconds!)).toBe(estimatePodcastSeconds(podcastChars(lines)));
    const audio = (await authoring.getDraft(db, courseId))!.document.extras!.podcast!.audio!;
    expect(audio.simulated).toBe(true);
    expect((await media.getAsset(db, audio.assetId))!.metadata?.coursePodcast?.simulated).toBe(true);
  }, 60_000);

  it('worker em demonstração recebendo gravação real: falha sem cobrar, retomável', async () => {
    const job = await approvedJob(longLines(' v5'));
    const { client, calls } = fakeClient();
    await processPodcastJob(job.id, { client, config: DEMO, log: () => {} });
    const failed = (await podcast.getPodcastJob(db, job.id))!;
    expect(failed.status).toBe('failed');
    expect(failed.lastError).toBe(PODCAST_SIM_WORKER_REAL_JOB);
    expect(failed.resumable).toBe(1);
    expect(calls.length).toBe(0);
    await podcast.cancelPodcastJob(db, job.id);
  });
});
