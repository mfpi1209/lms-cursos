import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getDb, media, podcastVideo, presenterCaptures } from '@lms/db';
import {
  PODCAST_VIDEO_RULES,
  buildPodcastVideoTurns,
  planPodcastVideoCuts,
  planPodcastVideoTakes,
  podcastVideoCoverage,
  podcastVideoTakeSeconds,
  quotePodcastVideo,
  speakerWindows,
  syntheticPodcastVideoSegments,
  type PodcastVideoCutPlan,
  type PodcastVideoSegment,
  type PodcastVideoTurn,
} from '@lms/course-schema';
import {
  ElevenLabsAdapter,
  ElevenLabsError,
  HeyGenAdapter,
  HeyGenError,
  PODCAST_VIDEO_ENGINE,
  PODCAST_VIDEO_WIDE_MODEL,
  PODCAST_VIDEO_WIDE_SECONDS,
  dialogueCaptionWords,
  estimatePodcastCost,
  mediaConfigFromEnv,
  mediaPriceTable,
  parseDialogueTimestampsResponse,
  partSegmentsToEpisode,
  podcastVideoPrices,
  podcastVideoTakeKey,
  podcastVideoWideKey,
  podcastVideoWidePrompt,
  type ElevenLabsAlignment,
  type HeyGenCinematicInput,
  type HeyGenCreateInput,
  type HeyGenVideoStatus,
  type MediaProviderConfig,
} from '@lms/media';
import {
  approxWords,
  buildCaptionCues,
  buildPodcastMaster,
  cutSpeakerAudio,
  generatePodcastStandIn,
  generatePodcastWideStandIn,
  generateSilenceMp3,
  renderPodcastNoticePng,
  renderPodcastTitlePng,
  renderPodcastVideo,
  runFfmpeg,
  toWebVtt,
  type CaptionWord,
  type RenderOverlays,
  type RenderTake,
} from '@lms/media/compose';
import { downloadVideo, readAsset } from './media';
import { storeWithRetry } from './narration';

/**
 * Produção do podcast em VÍDEO do curso (tabela `course_podcast_video_jobs`), com duas aprovações de gasto:
 * - etapa `audio`: cada parte (até 2.000 caracteres) é um pedido pago ao diálogo COM tempos do ElevenLabs; o corpo
 *   BRUTO da resposta é guardado e anotado ANTES de interpretar (nunca se paga duas vezes a mesma parte); depois o
 *   áudio-mestre, as vezes de fala, o plano de cortes, as tomadas, as legendas e a prévia de montagem (sem custo);
 *   termina esperando a segunda aprovação, com o orçamento exato do vídeo;
 * - etapa `video`: as tomadas são pedidas ao HeyGen (id do vídeo anotado logo depois do pedido; a chave de
 *   idempotência torna a repetição segura) e o trabalho fica em `generating` sem ninguém preso nele; a consulta do
 *   laço baixa o que ficou pronto e monta o episódio;
 * - etapa `edit`: remonta sem custo, com as tomadas que já existem;
 * - tomada ou parte já guardada (neste trabalho ou em outro do workspace, pela chave) é reaproveitada;
 * - modo de demonstração / ensaio: nenhum fornecedor; silêncio no lugar da voz e cartões no lugar dos apresentadores.
 */

export const PODCAST_VIDEO_MAX_ATTEMPTS = 3;
/** produção parada em `running` (fora de `generating`) por mais que isso: o worker caiu no meio */
export const PODCAST_VIDEO_RUNNING_MAX_AGE_MS = 30 * 60 * 1000;
/** vídeos no HeyGen sem resposta por mais que isso: a varredura marca como retomável */
export const PODCAST_VIDEO_GENERATING_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const PODCAST_VIDEO_SIM_WORKER_REAL_JOB = 'worker em modo de demonstração recebeu uma produção real do podcast em vídeo; nada foi cobrado. Ligue os provedores pagos no worker e retome.';
const REAL_PRESENTER_GONE = 'a autorização do apresentador real não está mais registrada (a captura foi apagada ou o avatar e a voz foram removidos); nada foi enviado. Registre a autorização de novo ou troque o apresentador antes de retomar.';

type Job = podcastVideo.PodcastVideoJobRow;
type Part = podcastVideo.PodcastVideoPart;
type Take = podcastVideo.PodcastVideoTake;
/** o clipe da dupla guarda também quantas vezes foi refeito (entra na chave de idempotência) */
type WideClip = podcastVideo.PodcastVideoWideClip & { retake?: number };

/** O que o worker precisa do ElevenLabs (os testes passam um falso). */
export interface DialogueTimestampsClient {
  textToDialogueWithTimestampsRaw(input: { inputs: Array<{ text: string; voice_id: string }>; modelId: string; languageCode?: string; outputFormat?: string }): Promise<{ raw: Uint8Array; characterCost?: number; requestId?: string; chars: number }>;
}

/** O que o worker precisa do HeyGen (os testes passam um falso). */
export interface AvatarVideoClient {
  uploadAsset(bytes: Uint8Array, mime: 'audio/mpeg' | 'audio/wav' | 'image/png' | 'image/jpeg' | 'image/webp'): Promise<{ assetId: string }>;
  createAvatarVideo(input: HeyGenCreateInput): Promise<{ videoId: string; status: string }>;
  createCinematicVideo(input: HeyGenCinematicInput): Promise<{ videoId: string; status: string }>;
  getVideo(videoId: string): Promise<{ status: HeyGenVideoStatus; videoUrl?: string; durationSeconds?: number; failureCode?: string; failureMessage?: string }>;
}

export interface ProcessPodcastVideoOptions {
  dialogue?: DialogueTimestampsClient;
  heygen?: AvatarVideoClient;
  /** baixa o vídeo pronto (padrão: `downloadVideo`) */
  download?: (url: string) => Promise<{ bytes: Uint8Array; mime: string }>;
  config?: MediaProviderConfig;
  log?: (m: string) => void;
}

/** Espera antes de uma nova tentativa automática (429/5xx). */
export function podcastVideoRetryDueAt(job: Pick<Job, 'attempts' | 'updatedAt'>): number {
  if (job.attempts < 1) return 0;
  return job.updatedAt.getTime() + Math.min(60_000, 10_000 * (job.attempts + 1));
}

/** Para o processamento sem mais nada a fazer (a falha, quando houver, já foi gravada). */
class Stop extends Error {
  constructor() {
    super('parada');
    this.name = 'Stop';
  }
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const idemKey = (s: string) => s.replace(/[^A-Za-z0-9_:.-]/g, '-').slice(0, 255);
const sortedParts = (job: Job): Part[] => [...(job.parts ?? [])].sort((a, b) => a.index - b.index);
/** 429/5xx/timeout do HeyGen, ou 409 de pedido em andamento com a mesma chave: repetir é seguro */
const heygenRetryable = (e: HeyGenError) => e.status === 429 || e.status >= 500 || e.status === 409;

function transcriptOf(job: Job): string {
  const name = (q: 'A' | 'B') => job.input.presenters[q]?.name || (q === 'A' ? 'Voz 1' : 'Voz 2');
  return job.input.lines.map((l) => `${name(l.quem)}: ${l.texto}`).join('\n').slice(0, 20000);
}

function meta(job: Job, role: 'part' | 'part_raw' | 'master' | 'take' | 'wide' | 'preview' | 'captions' | 'final') {
  return { coursePodcastVideo: { courseId: job.courseId, jobId: job.id, role, ...(job.simulated === 1 ? { simulated: true } : {}) } };
}

async function stillRunning(jobId: string): Promise<boolean> {
  return (await podcastVideo.getPodcastVideoJob(getDb(), jobId))?.status === 'running';
}

/** Sinal de vida durante trabalho local longo (montagem): a varredura de 30 min não derruba uma produção viva. */
async function withHeartbeat<T>(jobId: string, phase: string, fn: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => void podcastVideo.setPodcastVideoPhase(getDb(), jobId, phase).catch(() => {}), 5 * 60 * 1000);
  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}

async function decodeToWav(input: string, output: string) {
  await runFfmpeg(['-i', input, '-ac', '1', '-ar', '44100', '-c:a', 'pcm_s16le', output]);
  return output;
}

async function writeAssetTo(assetId: string, file: string): Promise<boolean> {
  const a = await media.getAsset(getDb(), assetId);
  if (!a) return false;
  await writeFile(file, await readAsset(a.storageKey));
  return true;
}

/* ------------------------------------------------------------------ */
/* Etapa de áudio                                                      */
/* ------------------------------------------------------------------ */

interface RecordedPart {
  part: Part;
  file: string;
  alignment?: ElevenLabsAlignment;
}

/** Interpreta o corpo bruto guardado e guarda o MP3 da parte (sem nova cobrança). */
async function finishPartFromRaw(job: Job, part: Part, raw: Uint8Array, file: string): Promise<RecordedPart> {
  const db = getDb();
  let parsed;
  try {
    parsed = parseDialogueTimestampsResponse(raw);
  } catch (e) {
    await podcastVideo.failPodcastVideoJob(db, job.id, `parte ${part.index + 1}: a resposta paga está guardada (asset ${part.rawAssetId}), mas não pôde ser interpretada (${msgOf(e)}); o dinheiro não se perdeu, mas alguém precisa conferir esse arquivo antes de gravar de novo`, { resumable: false });
    throw new Stop();
  }
  const segments = parsed.voiceSegments.map((s) => ({ voiceId: s.voiceId, start: s.start, end: s.end, inputIndex: s.inputIndex }));
  let assetId = part.assetId ?? undefined;
  if (!assetId) {
    // o corpo bruto já está guardado: falha de storage aqui é retomável sem nova cobrança
    const stored = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'audio', mime: 'audio/mpeg', bytes: parsed.audio, createdBy: job.approvedBy, metadata: meta(job, 'part') });
    assetId = stored.id;
  }
  await podcastVideo.patchPodcastVideoPart(db, job.id, part.index, { assetId, segments });
  await writeFile(file, parsed.audio);
  return { part: { ...part, assetId, segments }, file, alignment: parsed.alignment };
}

/** Alinhamento de uma parte já completa (para as legendas): relê o corpo bruto; sem ele, as legendas saem aproximadas. */
async function alignmentOf(part: Part): Promise<ElevenLabsAlignment | undefined> {
  if (!part.rawAssetId) return undefined;
  try {
    const a = await media.getAsset(getDb(), part.rawAssetId);
    if (!a) return undefined;
    return parseDialogueTimestampsResponse(await readAsset(a.storageKey)).alignment;
  } catch {
    return undefined;
  }
}

/** Grava (ou reaproveita) todas as partes do diálogo, na ordem. */
async function recordParts(job: Job, dir: string, cfg: MediaProviderConfig, opts: ProcessPodcastVideoOptions, log: (m: string) => void): Promise<RecordedPart[]> {
  const db = getDb();
  const parts = sortedParts(job);
  const complete = (p: Part) => !!p.assetId && !!p.segments?.length;
  const reuse = await podcastVideo.reusablePodcastVideoParts(db, { workspaceId: job.workspaceId, keys: parts.filter((p) => !complete(p)).map((p) => p.key), simulated: false, excludeJobId: job.id });
  let client: DialogueTimestampsClient | undefined = opts.dialogue;
  const out: RecordedPart[] = [];
  for (const original of parts) {
    let part = original;
    const file = path.join(dir, `parte-${String(part.index).padStart(3, '0')}.mp3`);
    // 1) já guardada neste trabalho (tentativa anterior)
    if (complete(part)) {
      if (!(await writeAssetTo(part.assetId!, file))) {
        await podcastVideo.failPodcastVideoJob(db, job.id, `o áudio da parte ${part.index + 1} (já pago) não está mais no storage; confira antes de gravar de novo`, { resumable: false });
        throw new Stop();
      }
      out.push({ part, file, alignment: await alignmentOf(part) });
      continue;
    }
    // 2) já paga em outro trabalho do workspace (mesma chave)
    const r = reuse.get(part.key);
    if (r && r.part.assetId && (await media.getAsset(db, r.part.assetId))) {
      const patch: Partial<Part> = { assetId: r.part.assetId, segments: r.part.segments, reusedFrom: r.jobId, ...(r.part.rawAssetId ? { rawAssetId: r.part.rawAssetId } : {}) };
      await podcastVideo.patchPodcastVideoPart(db, job.id, part.index, patch);
      part = { ...part, ...patch };
      await writeAssetTo(part.assetId!, file);
      out.push({ part, file, alignment: await alignmentOf(part) });
      log(`[podcast-video] ${job.id} parte ${part.index + 1}: reaproveitada de ${r.jobId} (sem nova cobrança)`);
      continue;
    }
    // 3) paga e guardada em bruto, mas não interpretada (queda no meio): relê o bruto, sem pagar
    if (part.rawAssetId) {
      const a = await media.getAsset(db, part.rawAssetId);
      if (!a) {
        await podcastVideo.failPodcastVideoJob(db, job.id, `a resposta paga da parte ${part.index + 1} (asset ${part.rawAssetId}) não está mais no storage; confira antes de gravar de novo`, { resumable: false });
        throw new Stop();
      }
      out.push(await finishPartFromRaw(job, part, await readAsset(a.storageKey), file));
      log(`[podcast-video] ${job.id} parte ${part.index + 1}: interpretada de novo a partir da resposta guardada (sem nova cobrança)`);
      continue;
    }
    // 4) parte nova: confere o cancelamento antes de pagar
    if (!(await stillRunning(job.id))) {
      log(`[podcast-video] ${job.id} cancelada antes da parte ${part.index + 1}; nada novo foi cobrado`);
      throw new Stop();
    }
    client ??= new ElevenLabsAdapter(cfg.elevenLabsApiKey!);
    let res: Awaited<ReturnType<DialogueTimestampsClient['textToDialogueWithTimestampsRaw']>>;
    try {
      res = await client.textToDialogueWithTimestampsRaw({ inputs: part.inputs.map((i) => ({ text: i.text, voice_id: i.voice_id })), modelId: job.input.modelId, languageCode: 'pt', outputFormat: job.input.outputFormat });
    } catch (e) {
      const msg = `parte ${part.index + 1}: ${msgOf(e)}`;
      if (e instanceof ElevenLabsError && e.status === 200) {
        // depois do 200: pode ter sido cobrado; nunca repetimos sozinhos
        await podcastVideo.failPodcastVideoJob(db, job.id, `${msg} (a parte pode ter sido cobrada; não repetimos automaticamente)`, { resumable: false });
      } else if (e instanceof ElevenLabsError && e.retryable && job.attempts < PODCAST_VIDEO_MAX_ATTEMPTS) {
        await podcastVideo.failPodcastVideoJob(db, job.id, msg, { retry: true });
        log(`[podcast-video] ${job.id} ${msg}; volta para a fila (tentativa ${job.attempts})`);
      } else {
        // recusa antes de cobrar (400, voz inválida…) ou tentativas esgotadas: as partes guardadas ficam
        await podcastVideo.failPodcastVideoJob(db, job.id, msg, { resumable: true });
      }
      throw new Stop();
    }
    // 5) guarda o corpo BRUTO antes de qualquer outra coisa (já foi pago)
    let raw;
    try {
      raw = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'document', mime: 'application/json', bytes: res.raw, createdBy: job.approvedBy, metadata: meta(job, 'part_raw') });
    } catch (e) {
      await podcastVideo.failPodcastVideoJob(db, job.id, `parte ${part.index + 1} paga, mas a resposta não pôde ser guardada (${msgOf(e)}); não repetimos automaticamente`, { resumable: false });
      throw new Stop();
    }
    const paid: Partial<Part> = { rawAssetId: raw.id, recordedAt: new Date().toISOString(), ...(res.characterCost !== undefined ? { characterCost: res.characterCost } : {}), ...(res.requestId ? { requestId: res.requestId } : {}) };
    await podcastVideo.patchPodcastVideoPart(db, job.id, part.index, paid);
    part = { ...part, ...paid };
    out.push(await finishPartFromRaw(job, part, res.raw, file));
    log(`[podcast-video] ${job.id} parte ${part.index + 1}/${parts.length} gravada (${part.chars} caracteres, custo ${res.characterCost ?? '?'} créditos)`);
  }
  return out;
}

/** Palavras com tempo para as legendas: alinhamento exato quando todas as partes têm; senão, aproximadas por vez de fala. */
function captionWords(turns: readonly PodcastVideoTurn[], recorded: readonly RecordedPart[] | null, partOffsets: readonly number[]): CaptionWord[] {
  if (recorded?.length && recorded.every((r) => r.alignment?.characters?.length)) {
    try {
      const words = recorded.flatMap((r, i) => dialogueCaptionWords(r.alignment!, partOffsets[i] ?? 0));
      if (words.length) return words;
    } catch {
      /* cai para as aproximadas */
    }
  }
  return turns.flatMap((t) => approxWords(t.text.replace(/\[[^\]]*\]/g, ' '), t.start, Math.max(0.3, t.end - t.start)));
}

async function processAudioStage(job: Job, dir: string, cfg: MediaProviderConfig, opts: ProcessPodcastVideoOptions, log: (m: string) => void) {
  const db = getDb();
  const input = job.input;
  const simulated = job.simulated === 1;
  let recorded: RecordedPart[] | null = null;
  let partFiles: string[];
  let synth: PodcastVideoSegment[] = [];
  if (simulated) {
    // ensaio / demonstração: nenhum fornecedor; uma "parte" de silêncio com a duração dos trechos estimados
    synth = syntheticPodcastVideoSegments(input.lines, { leadIn: 0 });
    const seconds = Math.max(1, synth.length ? synth[synth.length - 1]!.end : input.estimatedSeconds || 1);
    partFiles = [await generateSilenceMp3(path.join(dir, 'parte-sim.mp3'), seconds)];
  } else {
    // trava de gasto: worker em demonstração nunca grava um pedido real
    if (cfg.simulation || !cfg.elevenLabsApiKey) {
      await podcastVideo.failPodcastVideoJob(db, job.id, PODCAST_VIDEO_SIM_WORKER_REAL_JOB, { resumable: true });
      return;
    }
    // apresentador real: a voz clonada só é usada com a autorização ainda registrada
    for (const side of ['A', 'B'] as const) {
      if (!(await realPresenterAuthorized(job, side))) {
        await podcastVideo.failPodcastVideoJob(db, job.id, `${input.presenters[side].name}: ${REAL_PRESENTER_GONE}`, { resumable: true });
        return;
      }
    }
    recorded = await recordParts(job, dir, cfg, opts, log);
    partFiles = recorded.map((r) => r.file);
  }

  // planejamento: áudio-mestre, vezes de fala, cortes e tomadas
  await podcastVideo.setPodcastVideoPhase(db, job.id, 'planning');
  const wav = path.join(dir, 'mestre.wav');
  const mp3 = path.join(dir, 'mestre.mp3');
  const master = await buildPodcastMaster({ parts: partFiles, outputWav: wav, outputMp3: mp3, leadInSeconds: PODCAST_VIDEO_RULES.leadInSeconds, tailOutSeconds: PODCAST_VIDEO_RULES.tailOutSeconds });
  const duration = master.durationSeconds;
  const voices = { A: input.presenters.A.voiceId, B: input.presenters.B.voiceId };
  const segments: PodcastVideoSegment[] = simulated
    ? synth.map((s) => ({ ...s, start: s.start + (master.partOffsets[0] ?? 0), end: s.end + (master.partOffsets[0] ?? 0) }))
    : recorded!.flatMap((r, i) => partSegmentsToEpisode({ inputs: r.part.inputs, segments: r.part.segments ?? [] }, voices, master.partOffsets[i] ?? 0));
  const turns = buildPodcastVideoTurns(segments);
  const cut = planPodcastVideoCuts(turns, duration, { seed: input.seed, wide: input.wide !== 'none', wideSyncsLips: input.wide === 'split', reactions: input.options.reactions });
  const plans = planPodcastVideoTakes(cut, { method: input.method, wideNeedsBoth: input.wide === 'split' });

  const keyed: Take[] = [];
  for (const p of plans) {
    const out = path.join(dir, `tomada-${p.id}.mp3`);
    await cutSpeakerAudio({ master: wav, output: out, from: p.from, to: p.to, keep: speakerWindows(turns, p.presenter, { from: p.from, to: p.to }) });
    const key = podcastVideoTakeKey({ lookId: input.presenters[p.presenter].lookId, engine: PODCAST_VIDEO_ENGINE, resolution: input.options.resolution, audioSha256: sha256(new Uint8Array(await readFile(out))) });
    keyed.push({ ...p, key, status: 'planned', retake: 0 });
  }
  const wideClips: WideClip[] = input.wide === 'bank'
    ? [{ key: podcastVideoWideKey({ lookIds: [input.presenters.A.lookId, input.presenters.B.lookId], prompt: podcastVideoWidePrompt(), model: PODCAST_VIDEO_WIDE_MODEL, seconds: PODCAST_VIDEO_WIDE_SECONDS, resolution: input.options.resolution }), seconds: PODCAST_VIDEO_WIDE_SECONDS, status: 'planned', retake: 0 }]
    : [];
  // tomadas e clipes já gerados no workspace (mesma chave): entram prontos, sem custo
  const reuse = await podcastVideo.reusablePodcastVideoClips(db, { workspaceId: job.workspaceId, keys: [...keyed.map((t) => t.key), ...wideClips.map((w) => w.key)], simulated, excludeJobId: job.id });
  const takes: Take[] = [];
  for (const t of keyed) {
    const r = reuse.get(t.key);
    takes.push(r && (await media.getAsset(db, r.assetId)) ? { ...t, assetId: r.assetId, reusedFrom: r.jobId, status: 'completed', ...(r.durationSeconds ? { durationSeconds: r.durationSeconds } : {}) } : t);
  }
  for (let i = 0; i < wideClips.length; i++) {
    const r = reuse.get(wideClips[i]!.key);
    if (r && (await media.getAsset(db, r.assetId))) wideClips[i] = { ...wideClips[i]!, assetId: r.assetId, reusedFrom: r.jobId, status: 'completed' };
  }

  // legendas e áudio-mestre
  const words = captionWords(turns, recorded, master.partOffsets);
  const vtt = toWebVtt(buildCaptionCues(words));
  const captions = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'captions', mime: 'text/vtt', bytes: new TextEncoder().encode(vtt), createdBy: job.approvedBy, metadata: meta(job, 'captions') });
  const masterAsset = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'audio', mime: 'audio/mpeg', bytes: new Uint8Array(await readFile(mp3)), durationSeconds: duration, transcript: transcriptOf(job), createdBy: job.approvedBy, metadata: meta(job, 'master') });
  await podcastVideo.patchPodcastVideoState(db, job.id, { audio: { masterAssetId: masterAsset.id, durationSeconds: duration, turns, captionsAssetId: captions.id }, cut, takes, wideClips });
  log(`[podcast-video] ${job.id} plano pronto: ${Math.round(duration)} s, ${cut.shots.length} planos, ${takes.length} tomada(s) (${takes.filter((t) => t.assetId).length} reaproveitadas)`);

  // prévia de montagem sem custo: o áudio real com cartões no lugar dos apresentadores
  await podcastVideo.setPodcastVideoPhase(db, job.id, 'preview');
  const previewTakes: RenderTake[] = [];
  for (const side of ['A', 'B'] as const) {
    const file = await generatePodcastStandIn({ output: path.join(dir, `previa-${side}.mp4`), seconds: duration, name: input.presenters[side].name, label: `Câmera ${side} · prévia`, side, workDir: dir });
    previewTakes.push({ presenter: side, from: 0, to: duration, file });
  }
  const previewClips = input.wide === 'bank' ? [await generatePodcastWideStandIn({ output: path.join(dir, 'previa-aberto.mp4'), seconds: PODCAST_VIDEO_WIDE_SECONDS, workDir: dir })] : undefined;
  const previewOut = path.join(dir, 'previa.mp4');
  const previewOverlays = await overlaysFor(job, duration, dir);
  await withHeartbeat(job.id, 'preview', () => renderPodcastVideo({
    master: wav, duration, shots: cut.shots.map((s) => ({ camera: s.camera, start: s.start, end: s.end })), takes: previewTakes,
    wide: { source: input.wide, ...(previewClips ? { clips: previewClips } : {}) }, overlays: previewOverlays, output: previewOut, workDir: dir, quality: 'fast',
  }));
  const preview = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'video', mime: 'video/mp4', bytes: new Uint8Array(await readFile(previewOut)), durationSeconds: duration, createdBy: job.approvedBy, metadata: meta(job, 'preview') });
  await podcastVideo.patchPodcastVideoState(db, job.id, { previewAssetId: preview.id });

  // orçamento exato do vídeo (só o que ainda falta gerar) e custo real do áudio
  const takeSeconds = podcastVideoTakeSeconds(takes.filter((t) => !t.assetId));
  const wideBankSeconds = wideClips.filter((w) => !w.assetId).reduce((n, w) => n + w.seconds, 0);
  const q = simulated ? { videoUsd: 0, wideUsd: 0, totalUsd: 0 } : quotePodcastVideo({ chargedChars: 0, takeSeconds, wideBankSeconds, prices: podcastVideoPrices() });
  let costActualUsd = 0;
  let creditsActual: number | null = null;
  if (!simulated) {
    const latest = (await podcastVideo.getPodcastVideoJob(db, job.id)) ?? job;
    const paid = latest.parts.filter((p) => p.rawAssetId && !p.reusedFrom);
    const costs = paid.map((p) => p.characterCost).filter((c): c is number => typeof c === 'number');
    creditsActual = costs.length ? Math.round(costs.reduce((a, c) => a + c, 0)) : null;
    costActualUsd = estimatePodcastCost(paid.reduce((n, p) => n + p.chars, 0)).usd;
  }
  await podcastVideo.awaitPodcastVideoApproval(db, job.id, {
    videoQuote: { takeSeconds, wideBankSeconds, videoUsd: q.videoUsd, wideUsd: q.wideUsd, totalUsd: q.totalUsd, computedAt: new Date().toISOString() },
    costActualUsd, creditsActual, durationSeconds: duration,
  });
  log(`[podcast-video] ${job.id} áudio pronto; esperando a aprovação do vídeo (US$ ${q.totalUsd.toFixed(2)}${simulated ? ', simulado' : ''})`);
}

/** Letreiros: a pergunta na abertura e o aviso de IA o episódio inteiro (conforme as opções). */
async function overlaysFor(job: Job, duration: number, dir: string): Promise<RenderOverlays | undefined> {
  const o = job.input.options;
  const overlays: RenderOverlays = {};
  if (o.titleCard && job.input.pergunta?.trim()) {
    overlays.titlePng = await renderPodcastTitlePng({ output: path.join(dir, 'letreiro-pergunta.png'), question: job.input.pergunta.trim() });
    overlays.titleFrom = 0.4;
    overlays.titleUntil = Math.min(6, duration / 2);
  }
  if (o.aiNotice) overlays.alwaysPngs = [await renderPodcastNoticePng({ output: path.join(dir, 'aviso-ia.png'), text: 'Apresentadores gerados por IA' })];
  return overlays.titlePng || overlays.alwaysPngs ? overlays : undefined;
}

/* ------------------------------------------------------------------ */
/* Etapa de vídeo                                                      */
/* ------------------------------------------------------------------ */

/** Apresentador real: a captura com a autorização ainda existe e o avatar/voz gerados dela não foram removidos. */
async function realPresenterAuthorized(job: Job, side: 'A' | 'B'): Promise<boolean> {
  const p = job.input.presenters[side];
  if (!p.real) return true;
  if (!p.captureId) return false;
  const cap = await presenterCaptures.getCapture(getDb(), job.workspaceId, p.captureId);
  if (!cap || !cap.consentAt || !cap.consentTermVersion?.trim()) return false;
  // `clearGeneration` remove o personagem e a voz no fornecedor: o visual congelado no trabalho não vale mais
  if (!cap.generation || cap.generation.simulated) return false;
  return true;
}

async function processVideoStage(job: Job, dir: string, cfg: MediaProviderConfig, opts: ProcessPodcastVideoOptions, log: (m: string) => void) {
  const db = getDb();
  const input = job.input;
  const simulated = job.simulated === 1;
  const st = job.state ?? {};
  if (!st.audio || !st.cut || !st.takes) {
    await podcastVideo.failPodcastVideoJob(db, job.id, 'a etapa de vídeo começou sem o áudio, o plano de cortes ou as tomadas da etapa anterior; produza o áudio de novo', { resumable: false });
    return;
  }
  if (!simulated && !st.videoApproval) {
    await podcastVideo.failPodcastVideoJob(db, job.id, 'a etapa de vídeo não tem a segunda aprovação de gasto registrada; nada foi enviado. Aprove o orçamento do vídeo e retome.', { resumable: true });
    return;
  }

  // tomadas que falharam numa tentativa anterior: refeitas com outra chave de idempotência
  const takes: Take[] = st.takes.map((t) => ({ ...t }));
  for (let i = 0; i < takes.length; i++) {
    const t = takes[i]!;
    if (t.status === 'failed' && !t.assetId) {
      const patch = { status: 'planned' as const, retake: (t.retake ?? 0) + 1, videoId: null, error: null, submittedAt: null } as unknown as Partial<Take>;
      await podcastVideo.patchPodcastVideoTake(db, job.id, i, patch);
      takes[i] = { ...t, status: 'planned', retake: (t.retake ?? 0) + 1, videoId: undefined, error: undefined, submittedAt: undefined };
    }
  }
  const wides: WideClip[] = (st.wideClips ?? []).map((w) => ({ ...w }));
  for (let i = 0; i < wides.length; i++) {
    const w = wides[i]!;
    if (w.status === 'failed' && !w.assetId) {
      const patch = { status: 'planned', retake: (w.retake ?? 0) + 1, videoId: null, error: null, submittedAt: null } as unknown as Partial<WideClip>;
      await podcastVideo.patchPodcastVideoWideClip(db, job.id, i, patch);
      wides[i] = { ...w, status: 'planned', retake: (w.retake ?? 0) + 1, videoId: undefined, error: undefined, submittedAt: undefined };
    }
  }

  // reaproveita pela chave o que outro trabalho já gerou
  const pendingKeys = [...takes.filter((t) => !t.assetId).map((t) => t.key), ...wides.filter((w) => !w.assetId).map((w) => w.key)];
  const reuse = await podcastVideo.reusablePodcastVideoClips(db, { workspaceId: job.workspaceId, keys: pendingKeys, simulated, excludeJobId: job.id });
  for (let i = 0; i < takes.length; i++) {
    const t = takes[i]!;
    const r = t.assetId ? undefined : reuse.get(t.key);
    if (r && (await media.getAsset(db, r.assetId))) {
      const patch: Partial<Take> = { assetId: r.assetId, reusedFrom: r.jobId, status: 'completed', ...(r.durationSeconds ? { durationSeconds: r.durationSeconds } : {}) };
      await podcastVideo.patchPodcastVideoTake(db, job.id, i, patch);
      takes[i] = { ...t, ...patch };
      log(`[podcast-video] ${job.id} tomada ${t.id}: reaproveitada de ${r.jobId} (sem nova cobrança)`);
    }
  }
  for (let i = 0; i < wides.length; i++) {
    const w = wides[i]!;
    const r = w.assetId ? undefined : reuse.get(w.key);
    if (r && (await media.getAsset(db, r.assetId))) {
      const patch: Partial<WideClip> = { assetId: r.assetId, reusedFrom: r.jobId, status: 'completed' };
      await podcastVideo.patchPodcastVideoWideClip(db, job.id, i, patch);
      wides[i] = { ...w, ...patch };
      log(`[podcast-video] ${job.id} clipe da dupla: reaproveitado de ${r.jobId} (sem nova cobrança)`);
    }
  }

  const pendingTakes = takes.filter((t) => !t.assetId);
  const pendingWides = wides.filter((w) => !w.assetId);
  if (!simulated && (pendingTakes.length || pendingWides.length)) {
    // apresentador real: a autorização tem de continuar registrada antes de enviar qualquer coisa dele
    for (const side of ['A', 'B'] as const) {
      const needed = pendingWides.length > 0 || pendingTakes.some((t) => t.presenter === side);
      if (needed && !(await realPresenterAuthorized(job, side))) {
        await podcastVideo.failPodcastVideoJob(db, job.id, `${input.presenters[side].name}: ${REAL_PRESENTER_GONE}`, { resumable: true });
        return;
      }
    }
    // trava de gasto: worker em demonstração nunca pede vídeo de um trabalho real
    if (cfg.simulation || !cfg.heygenApiKey) {
      await podcastVideo.failPodcastVideoJob(db, job.id, PODCAST_VIDEO_SIM_WORKER_REAL_JOB, { resumable: true });
      return;
    }
  }

  const heygen: AvatarVideoClient | undefined = simulated ? undefined : (opts.heygen ?? (pendingTakes.length || pendingWides.length ? new HeyGenAdapter(cfg.heygenApiKey!) : undefined));
  let masterWav: string | undefined;
  const ensureMasterWav = async () => {
    if (masterWav) return masterWav;
    const mp3 = path.join(dir, 'mestre-envio.mp3');
    if (!(await writeAssetTo(st.audio!.masterAssetId, mp3))) throw new Error('o áudio-mestre não está mais no storage; produza o áudio de novo');
    masterWav = await decodeToWav(mp3, path.join(dir, 'mestre-envio.wav'));
    return masterWav;
  };
  const heygenFailure = async (e: unknown, what: string): Promise<never> => {
    if (e instanceof HeyGenError && heygenRetryable(e) && job.attempts < PODCAST_VIDEO_MAX_ATTEMPTS) {
      // a chave de idempotência torna a repetição segura (o HeyGen não cobra duas vezes o mesmo pedido)
      await podcastVideo.failPodcastVideoJob(db, job.id, `${what}: ${e.message}`, { retry: true });
      log(`[podcast-video] ${job.id} ${what}: ${e.message}; volta para a fila (tentativa ${job.attempts})`);
    } else if (e instanceof HeyGenError) {
      await podcastVideo.failPodcastVideoJob(db, job.id, `${what}: o HeyGen recusou o pedido (${e.status}: ${e.message}); nada foi cobrado por esta tomada`, { resumable: true });
    } else {
      await podcastVideo.failPodcastVideoJob(db, job.id, `${what}: ${msgOf(e)}`, { resumable: true });
    }
    throw new Stop();
  };

  for (let i = 0; i < takes.length; i++) {
    const t = takes[i]!;
    if (t.assetId) continue;
    const seconds = Math.max(0.5, t.to - t.from);
    if (simulated) {
      // ensaio / demonstração: cartão parado no lugar do apresentador
      const file = await generatePodcastStandIn({ output: path.join(dir, `tomada-${t.id}.mp4`), seconds, name: input.presenters[t.presenter].name, label: `Câmera ${t.presenter} · ensaio`, side: t.presenter, workDir: dir });
      const a = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'video', mime: 'video/mp4', bytes: new Uint8Array(await readFile(file)), durationSeconds: seconds, createdBy: job.approvedBy, metadata: meta(job, 'take') });
      const patch: Partial<Take> = { assetId: a.id, durationSeconds: seconds, status: 'completed' };
      await podcastVideo.patchPodcastVideoTake(db, job.id, i, patch);
      takes[i] = { ...t, ...patch };
      continue;
    }
    // já pedida (tentativa anterior): só espera; nunca pede de novo
    if (t.videoId) continue;
    if (!(await stillRunning(job.id))) {
      log(`[podcast-video] ${job.id} cancelada antes da tomada ${t.id}; nada novo foi pedido`);
      return;
    }
    let audioAssetId = t.heygenAudioAssetId ?? undefined;
    if (!audioAssetId) {
      const wav = await ensureMasterWav();
      const out = path.join(dir, `envio-${t.id}.mp3`);
      await cutSpeakerAudio({ master: wav, output: out, from: t.from, to: t.to, keep: speakerWindows(st.audio.turns, t.presenter, { from: t.from, to: t.to }) });
      try {
        audioAssetId = (await heygen!.uploadAsset(new Uint8Array(await readFile(out)), 'audio/mpeg')).assetId;
      } catch (e) {
        await heygenFailure(e, `tomada ${t.id} (envio do áudio)`);
      }
      await podcastVideo.patchPodcastVideoTake(db, job.id, i, { heygenAudioAssetId: audioAssetId });
    }
    // cancelamento concorrente prevalece: nenhum vídeo é pedido depois dele
    if (!(await stillRunning(job.id))) return;
    const presenter = input.presenters[t.presenter];
    const request: HeyGenCreateInput = {
      title: `podcast ${job.courseId}/${job.id}/${t.id}`,
      avatarId: presenter.lookId,
      audioAssetId,
      // tela cheia com o cenário do próprio visual sentado (como a câmera principal `full_frame` do plano único)
      aspectRatio: 'auto',
      keepLookBackground: true,
      resolution: input.options.resolution,
      engine: PODCAST_VIDEO_ENGINE,
      idempotencyKey: idemKey(`${job.id}:${t.id}:${t.retake ?? 0}`),
    };
    let created: { videoId: string };
    try {
      created = await heygen!.createAvatarVideo(request);
    } catch (e) {
      await heygenFailure(e, `tomada ${t.id}`);
      throw e;
    }
    // anota o pedido ANTES de qualquer outra coisa (o vídeo pode ser cobrado)
    const patch: Partial<Take> = { videoId: created.videoId, status: 'submitted', submittedAt: new Date().toISOString() };
    await podcastVideo.patchPodcastVideoTake(db, job.id, i, patch);
    takes[i] = { ...t, ...patch, heygenAudioAssetId: audioAssetId };
    log(`[podcast-video] ${job.id} tomada ${t.id} (${t.presenter}, ${seconds.toFixed(1)} s) enviada ao HeyGen: ${created.videoId}`);
  }

  for (let i = 0; i < wides.length; i++) {
    const w = wides[i]!;
    if (w.assetId) continue;
    if (simulated) {
      const file = await generatePodcastWideStandIn({ output: path.join(dir, `aberto-${i}.mp4`), seconds: w.seconds, workDir: dir });
      const a = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'video', mime: 'video/mp4', bytes: new Uint8Array(await readFile(file)), durationSeconds: w.seconds, createdBy: job.approvedBy, metadata: meta(job, 'wide') });
      const patch: Partial<WideClip> = { assetId: a.id, status: 'completed' };
      await podcastVideo.patchPodcastVideoWideClip(db, job.id, i, patch);
      wides[i] = { ...w, ...patch };
      continue;
    }
    if (w.videoId) continue;
    if (!(await stillRunning(job.id))) return;
    let created: { videoId: string };
    try {
      created = await heygen!.createCinematicVideo({
        title: `podcast ${job.courseId}/${job.id}/aberto-${i}`,
        lookIds: [input.presenters.A.lookId, input.presenters.B.lookId],
        prompt: podcastVideoWidePrompt(),
        durationSeconds: w.seconds,
        model: PODCAST_VIDEO_WIDE_MODEL,
        resolution: input.options.resolution,
        // duas pessoas em quadro: o sufixo de segurança é o da dupla (o de uma pessoa só pediria "única pessoa")
        people: 2,
        idempotencyKey: idemKey(`${job.id}:aberto-${i}:${w.retake ?? 0}`),
      });
    } catch (e) {
      await heygenFailure(e, 'clipe da dupla');
      throw e;
    }
    const patch: Partial<WideClip> = { videoId: created.videoId, status: 'submitted', submittedAt: new Date().toISOString() };
    await podcastVideo.patchPodcastVideoWideClip(db, job.id, i, patch);
    wides[i] = { ...w, ...patch };
    log(`[podcast-video] ${job.id} clipe da dupla enviado ao HeyGen: ${created.videoId}`);
  }

  if (takes.every((t) => t.assetId) && wides.every((w) => w.assetId)) {
    const fresh = await podcastVideo.getPodcastVideoJob(db, job.id);
    if (fresh?.status !== 'running') return;
    await podcastVideo.setPodcastVideoPhase(db, job.id, 'editing');
    await assemble(fresh, 'video', dir, log);
    return;
  }
  // não fica preso esperando o HeyGen: a consulta do laço baixa e monta
  await podcastVideo.setPodcastVideoPhase(db, job.id, 'generating');
  log(`[podcast-video] ${job.id} aguardando o HeyGen (${takes.filter((t) => !t.assetId).length} tomada(s), ${wides.filter((w) => !w.assetId).length} clipe(s) da dupla)`);
}

/* ------------------------------------------------------------------ */
/* Montagem (fim da etapa de vídeo e etapa de remontagem)              */
/* ------------------------------------------------------------------ */

async function assemble(job: Job, stage: 'video' | 'edit', dir: string, log: (m: string) => void) {
  const db = getDb();
  const input = job.input;
  const st = job.state ?? {};
  if (!st.audio || !st.takes) throw new Error('produção sem áudio ou tomadas para montar');
  const duration = st.audio.durationSeconds;
  await withHeartbeat(job.id, 'editing', async () => {
    const mp3 = path.join(dir, 'mestre-final.mp3');
    if (!(await writeAssetTo(st.audio!.masterAssetId, mp3))) throw new Error('o áudio-mestre não está mais no storage');
    const wav = await decodeToWav(mp3, path.join(dir, 'mestre-final.wav'));
    const ready = st.takes!.filter((t) => t.assetId);
    const takeFiles: RenderTake[] = [];
    for (const t of ready) {
      const a = await media.getAsset(db, t.assetId!);
      if (!a) throw new Error(`o vídeo da tomada ${t.id} não está mais no storage`);
      const file = path.join(dir, `final-${t.id}.${a.mimeType === 'video/webm' ? 'webm' : 'mp4'}`);
      await writeFile(file, await readAsset(a.storageKey));
      takeFiles.push({ presenter: t.presenter, from: t.from, to: t.to, file });
    }
    const clips: string[] = [];
    for (const [i, w] of (st.wideClips ?? []).entries()) {
      if (!w.assetId) continue;
      const file = path.join(dir, `final-aberto-${i}.mp4`);
      if (!(await writeAssetTo(w.assetId, file))) throw new Error('o clipe da dupla não está mais no storage');
      clips.push(file);
    }
    let cut: PodcastVideoCutPlan;
    if (stage === 'edit' || !st.cut) {
      // remontagem: novo sorteio/opções, só com a imagem que já existe
      cut = planPodcastVideoCuts(st.audio!.turns, duration, { seed: input.seed, wide: input.wide !== 'none', wideSyncsLips: input.wide === 'split', reactions: input.options.reactions, coverage: podcastVideoCoverage(ready), wideNeedsBoth: input.wide === 'split' });
      await podcastVideo.patchPodcastVideoState(db, job.id, { cut, ...(stage === 'edit' ? { edits: (st.edits ?? 0) + 1 } : {}) });
    } else cut = st.cut;
    const output = path.join(dir, 'episodio.mp4');
    const rendered = await renderPodcastVideo({
      master: wav, duration, shots: cut.shots.map((s) => ({ camera: s.camera, start: s.start, end: s.end })), takes: takeFiles,
      wide: { source: input.wide, ...(clips.length ? { clips } : {}) }, overlays: await overlaysFor(job, duration, dir), output, workDir: dir, quality: 'final',
    });
    const finalDuration = rendered.durationSeconds || duration;
    const asset = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'video', mime: 'video/mp4', bytes: new Uint8Array(await readFile(output)), durationSeconds: finalDuration, transcript: transcriptOf(job), createdBy: job.approvedBy, metadata: meta(job, 'final') });
    // custo real: na remontagem nada novo foi pago (o custo já registrado fica); no vídeo, áudio + o que foi gerado agora
    let costActualUsd = job.costActualUsd ?? 0;
    if (stage === 'video' && job.simulated !== 1) {
      const prices = mediaPriceTable();
      const latest = (await podcastVideo.getPodcastVideoJob(db, job.id)) ?? job;
      const paidTakes = (latest.state.takes ?? []).filter((t) => t.assetId && !t.reusedFrom);
      const paidWides = (latest.state.wideClips ?? []).filter((w) => w.assetId && !w.reusedFrom);
      const takeSeconds = paidTakes.reduce((n, t) => n + (t.durationSeconds ?? Math.max(0, t.to - t.from)), 0);
      const wideSeconds = paidWides.reduce((n, w) => n + w.seconds, 0);
      costActualUsd = Math.round(((job.costActualUsd ?? 0) + takeSeconds * prices.heygenUsdPerSecond + wideSeconds * prices.heygenCinematicUsdPerSecond) * 1_000_000) / 1_000_000;
    }
    await podcastVideo.finishPodcastVideoJob(db, job.id, { outputAssetId: asset.id, durationSeconds: finalDuration, costActualUsd });
    log(`[podcast-video] ${job.id} episódio pronto (${stage === 'edit' ? 'remontado' : 'montado'}): ${Math.round(finalDuration)} s, ${cut.shots.length} planos${job.simulated === 1 ? ', simulado' : ''}`);
  });
}

/* ------------------------------------------------------------------ */
/* Entradas do worker                                                  */
/* ------------------------------------------------------------------ */

/** Processa uma produção da fila. Nunca mantém transação aberta durante chamadas externas. */
export async function processPodcastVideoJob(jobId: string, opts: ProcessPodcastVideoOptions = {}) {
  const log = opts.log ?? ((m: string) => console.log(m));
  const db = getDb();
  const pre = await podcastVideo.getPodcastVideoJob(db, jobId);
  if (!pre || pre.status !== 'queued') return;
  if (Date.now() < podcastVideoRetryDueAt(pre)) return;
  const job = await podcastVideo.claimPodcastVideoJob(db, jobId);
  if (!job) return;
  const cfg = opts.config ?? mediaConfigFromEnv();
  const dir = await mkdtemp(path.join(tmpdir(), 'podcast-video-'));
  try {
    if (job.stage === 'audio') await processAudioStage(job, dir, cfg, opts, log);
    else if (job.stage === 'video') await processVideoStage(job, dir, cfg, opts, log);
    else await assemble(job, 'edit', dir, log);
  } catch (e) {
    if (e instanceof Stop) return;
    // o que foi pago está guardado (parte bruta, id do vídeo, vídeo baixado): retomável
    const msg = msgOf(e);
    await podcastVideo.failPodcastVideoJob(db, job.id, msg, { resumable: true });
    console.error(`[podcast-video] ${job.id} falhou: ${msg}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Produções na fila (inclusive as que voltaram por 429/5xx): o laço do worker chama a cada poucos segundos. */
export async function dispatchQueuedPodcastVideoJobs(opts: ProcessPodcastVideoOptions = {}) {
  const queued = await podcastVideo.listQueuedPodcastVideoJobs(getDb(), 5);
  for (const j of queued) await processPodcastVideoJob(j.id, opts);
}

let pollSimWarned = false;

/** Consulta o HeyGen pelas produções em `generating`: baixa o que ficou pronto e, com tudo pronto, monta. */
export async function pollGeneratingPodcastVideoJobs(opts: ProcessPodcastVideoOptions = {}) {
  const log = opts.log ?? ((m: string) => console.log(m));
  const db = getDb();
  const cfg = opts.config ?? mediaConfigFromEnv();
  const download = opts.download ?? downloadVideo;
  const jobs = await podcastVideo.listGeneratingPodcastVideoJobs(db, 10);
  for (const listed of jobs) {
    if (!opts.heygen && (cfg.simulation || !cfg.heygenApiKey)) {
      if (!pollSimWarned) console.warn('[podcast-video] worker em modo de demonstração: produções reais em geração no HeyGen não são consultadas');
      pollSimWarned = true;
      continue;
    }
    const heygen: AvatarVideoClient = opts.heygen ?? new HeyGenAdapter(cfg.heygenApiKey!);
    let changed = false;
    const fetchOne = async (videoId: string, label: string, role: 'take' | 'wide', onDone: (assetId: string, durationSeconds: number | undefined) => Promise<void>, onFail: (error: string) => Promise<void>) => {
      try {
        const v = await heygen.getVideo(videoId);
        if (v.status === 'completed' && v.videoUrl) {
          const { bytes, mime } = await download(v.videoUrl);
          const a = await storeWithRetry({ workspaceId: listed.workspaceId, kind: 'video', mime: mime === 'video/webm' ? 'video/webm' : 'video/mp4', bytes, ...(v.durationSeconds ? { durationSeconds: v.durationSeconds } : {}), createdBy: listed.approvedBy, metadata: meta(listed, role) });
          await onDone(a.id, v.durationSeconds);
          changed = true;
          log(`[podcast-video] ${listed.id} ${label} pronta e guardada`);
        } else if (v.status === 'failed') {
          await onFail(v.failureMessage || v.failureCode || 'o HeyGen não gerou o vídeo');
          changed = true;
          log(`[podcast-video] ${listed.id} ${label} falhou no HeyGen: ${v.failureMessage ?? v.failureCode ?? '?'}`);
        }
      } catch (e) {
        // rede/HeyGen fora do ar: tenta no próximo ciclo
        log(`[podcast-video] ${listed.id} ${label}: consulta falhou (${msgOf(e)}); tento no próximo ciclo`);
      }
    };
    for (const [i, t] of (listed.state.takes ?? []).entries()) {
      if (!t.videoId || t.assetId || t.status === 'failed') continue;
      await fetchOne(t.videoId, `tomada ${t.id}`, 'take',
        (assetId, d) => podcastVideo.patchPodcastVideoTake(db, listed.id, i, { assetId, durationSeconds: d ?? Math.max(0, t.to - t.from), status: 'completed' }),
        (error) => podcastVideo.patchPodcastVideoTake(db, listed.id, i, { status: 'failed', error }));
    }
    for (const [i, w] of (listed.state.wideClips ?? []).entries()) {
      if (!w.videoId || w.assetId || w.status === 'failed') continue;
      await fetchOne(w.videoId, 'clipe da dupla', 'wide',
        (assetId) => podcastVideo.patchPodcastVideoWideClip(db, listed.id, i, { assetId, status: 'completed' }),
        (error) => podcastVideo.patchPodcastVideoWideClip(db, listed.id, i, { status: 'failed', error }));
    }
    const job = await podcastVideo.getPodcastVideoJob(db, listed.id);
    if (!job || job.status !== 'running' || job.phase !== 'generating') continue;
    const all = [...(job.state.takes ?? []).map((t) => ({ label: `tomada ${t.id}`, ...t })), ...(job.state.wideClips ?? []).map((w) => ({ label: 'clipe da dupla', ...w }))];
    const failed = all.filter((c) => !c.assetId && c.status === 'failed');
    const pending = all.filter((c) => !c.assetId && c.status !== 'failed');
    if (failed.length && !pending.length) {
      const list = failed.map((c) => `${c.label} (${c.error ?? 'sem motivo informado'})`).join('; ');
      await podcastVideo.failPodcastVideoJob(db, job.id, `o HeyGen não gerou: ${list}. Retomar refaz só o que falhou; o resto já está guardado.`, { resumable: true });
      continue;
    }
    if (!pending.length && !failed.length) {
      const row = await podcastVideo.advancePodcastVideoPhase(db, job.id, 'generating', 'editing');
      if (!row) continue;
      const dir = await mkdtemp(path.join(tmpdir(), 'podcast-video-'));
      try {
        await assemble(row, 'video', dir, log);
      } catch (e) {
        const msg = msgOf(e);
        await podcastVideo.failPodcastVideoJob(db, job.id, `montagem: ${msg}`, { resumable: true });
        console.error(`[podcast-video] ${job.id} montagem falhou: ${msg}`);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      continue;
    }
    // sinal de vida só quando algo mudou: a varredura de 6 h vale para quem está parado de verdade
    if (changed) await podcastVideo.setPodcastVideoPhase(db, job.id, 'generating');
  }
}
