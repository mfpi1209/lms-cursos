import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getDb, authoring, media, podcast } from '@lms/db';
import { ElevenLabsAdapter, ElevenLabsError, estimatePodcastCost, mediaConfigFromEnv, PODCAST_REQUEST_MAX_CHARS, type MediaProviderConfig } from '@lms/media';
import { generateSilenceMp3, joinPodcastAudio } from '@lms/media/compose';
import { readAsset } from './media';
import { storeWithRetry } from './narration';

/**
 * Gravação do podcast do curso (tabela `course_podcast_jobs`), aprovada no estúdio com orçamento:
 * - cada parte (até 2.000 caracteres) é um pedido pago ao Text to Dialogue; o MP3 da parte é guardado no storage e
 *   anotado no trabalho ANTES de pedir a parte seguinte;
 * - parte já guardada (neste trabalho ou em outro do workspace, pela chave texto + vozes + modelo) é reaproveitada:
 *   uma retomada nunca paga de novo;
 * - erro depois de um 200 (áudio pago e não guardado) NUNCA é repetido automaticamente e não é retomável;
 * - 429/5xx/timeout antes de qualquer cobrança do pedido voltam à fila (até 3 tentativas);
 * - no fim, as partes são emendadas com o volume nivelado (ffmpeg), o MP3 vira asset do workspace e o rascunho do
 *   curso recebe `extras.podcast.audio`;
 * - modo de demonstração: nada é chamado; um MP3 de silêncio com a duração estimada, marcado como simulado.
 */

export const PODCAST_MAX_ATTEMPTS = 3;
/** gravação parada em `running` por mais que isso: o worker caiu no meio (a varredura marca como retomável) */
export const PODCAST_RUNNING_MAX_AGE_MS = 30 * 60 * 1000;
export const PODCAST_SIM_WORKER_REAL_JOB = 'worker em modo de demonstração recebeu uma gravação real; nada foi cobrado. Ligue os provedores pagos no worker e retome.';

/** O que o worker precisa do cliente do ElevenLabs (os testes passam um falso). */
export interface DialogueClient {
  textToDialogue(input: { inputs: Array<{ text: string; voice_id: string }>; modelId: string; languageCode?: string; outputFormat?: string }): Promise<{ bytes: Uint8Array; characterCost?: number; requestId?: string }>;
}

export interface ProcessPodcastOptions {
  client?: DialogueClient;
  config?: MediaProviderConfig;
  log?: (m: string) => void;
}

/** Espera antes de uma nova tentativa automática (429/5xx). */
export function podcastRetryDueAt(job: Pick<podcast.PodcastJobRow, 'attempts' | 'updatedAt'>): number {
  if (job.attempts < 1) return 0;
  return job.updatedAt.getTime() + Math.min(60_000, 10_000 * (job.attempts + 1));
}

async function attachAudio(job: podcast.PodcastJobRow, assetId: string, durationSeconds: number, simulated: boolean) {
  const parts = [...(job.parts ?? [])].sort((a, b) => a.index - b.index);
  await authoring.setPodcastAudio(getDb(), {
    courseId: job.courseId,
    userId: job.approvedBy,
    note: `Áudio do podcast gravado (${job.id}${simulated ? ', simulado' : ''})`,
    audio: {
      assetId,
      scriptHash: job.scriptHash,
      durationSeconds,
      simulated,
      jobId: job.id,
      recordedAt: new Date().toISOString(),
      voices: job.input.voices,
      model: job.input.modelId,
      parts: parts.map((p) => ({ falaIds: p.falaIds, chars: p.chars })),
    },
  });
}

function transcriptOf(job: podcast.PodcastJobRow): string {
  return job.input.lines.map((l) => `${l.quem === 'A' ? 'Voz 1' : 'Voz 2'}: ${l.texto}`).join('\n').slice(0, 20000);
}

/** Modo de demonstração: silêncio com a duração estimada, nenhum fornecedor. */
async function simulatePodcastJob(job: podcast.PodcastJobRow, dir: string, log: (m: string) => void) {
  const db = getDb();
  const seconds = Math.max(1, Math.round(job.input.estimatedSeconds || 1));
  const file = await generateSilenceMp3(path.join(dir, 'simulado.mp3'), seconds);
  const bytes = new Uint8Array(await readFile(file));
  const asset = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'audio', mime: 'audio/mpeg', bytes, durationSeconds: seconds, transcript: transcriptOf(job), createdBy: job.approvedBy, metadata: { coursePodcast: { courseId: job.courseId, jobId: job.id, role: 'final', simulated: true } } });
  await podcast.setPodcastJobPhase(db, job.id, 'attaching');
  await attachAudio(job, asset.id, seconds, true);
  await podcast.finishPodcastJob(db, job.id, { outputAssetId: asset.id, durationSeconds: seconds, costActualUsd: 0, creditsActual: null });
  log(`[podcast] ${job.id} simulado: silêncio de ${seconds} s (nada foi cobrado)`);
}

/** Processa uma gravação da fila. Nunca mantém transação aberta durante chamadas externas. */
export async function processPodcastJob(jobId: string, opts: ProcessPodcastOptions = {}) {
  const log = opts.log ?? ((m: string) => console.log(m));
  const db = getDb();
  const pre = await podcast.getPodcastJob(db, jobId);
  if (!pre || pre.status !== 'queued') return;
  if (Date.now() < podcastRetryDueAt(pre)) return;
  const job = await podcast.claimPodcastJob(db, jobId);
  if (!job) return;
  const cfg = opts.config ?? mediaConfigFromEnv();
  const dir = await mkdtemp(path.join(tmpdir(), 'podcast-'));
  try {
    if (job.simulated === 1) return await simulatePodcastJob(job, dir, log);
    // trava de gasto: worker em demonstração nunca grava (nem simula) um pedido real
    if (cfg.simulation || !cfg.elevenLabsApiKey) {
      await podcast.failPodcastJob(db, job.id, PODCAST_SIM_WORKER_REAL_JOB, { resumable: true });
      return;
    }
    const client: DialogueClient = opts.client ?? new ElevenLabsAdapter(cfg.elevenLabsApiKey);
    const parts = [...job.parts].sort((a, b) => a.index - b.index);
    const tooLong = parts.find((p) => p.chars > PODCAST_REQUEST_MAX_CHARS);
    if (tooLong) {
      await podcast.failPodcastJob(db, job.id, `a parte ${tooLong.index + 1} tem ${tooLong.chars} caracteres; o limite por pedido é ${PODCAST_REQUEST_MAX_CHARS}. Encurte as falas e aprove de novo.`, { resumable: false });
      return;
    }
    const reuse = await podcast.reusablePodcastParts(db, { workspaceId: job.workspaceId, keys: parts.filter((p) => !p.assetId).map((p) => p.key), simulated: false, excludeJobId: job.id });
    const files: string[] = [];
    for (const part of parts) {
      const file = path.join(dir, `parte-${String(part.index).padStart(3, '0')}.mp3`);
      // 1) já guardada neste trabalho (tentativa anterior)
      let assetId = part.assetId;
      // 2) já paga em outro trabalho do workspace (mesma chave)
      if (!assetId) {
        const r = reuse.get(part.key);
        if (r && (await media.getAsset(db, r.assetId))) {
          assetId = r.assetId;
          await podcast.patchPodcastJobPart(db, job.id, part.index, { assetId, reusedFrom: r.jobId });
          log(`[podcast] ${job.id} parte ${part.index + 1}: reaproveitada de ${r.jobId} (sem nova cobrança)`);
        }
      }
      if (assetId) {
        const a = await media.getAsset(db, assetId);
        if (!a) {
          await podcast.failPodcastJob(db, job.id, `o áudio da parte ${part.index + 1} (já pago) não está mais no storage; confira antes de gravar de novo`, { resumable: false });
          return;
        }
        await writeFile(file, await readAsset(a.storageKey));
        files.push(file);
        continue;
      }
      // 3) parte nova: confere o cancelamento antes de pagar
      const fresh = await podcast.getPodcastJob(db, job.id);
      if (fresh?.status !== 'running') {
        log(`[podcast] ${job.id} cancelada antes da parte ${part.index + 1}; nada novo foi cobrado`);
        return;
      }
      let res: Awaited<ReturnType<DialogueClient['textToDialogue']>>;
      try {
        res = await client.textToDialogue({ inputs: part.inputs.map((i) => ({ text: i.text, voice_id: i.voice_id })), modelId: job.input.modelId, languageCode: 'pt', outputFormat: job.input.outputFormat });
      } catch (e) {
        const msg = `parte ${part.index + 1}: ${e instanceof Error ? e.message : String(e)}`;
        if (e instanceof ElevenLabsError && e.status === 200) {
          // depois do 200: pode ter sido cobrado; nunca repetimos sozinhos
          await podcast.failPodcastJob(db, job.id, `${msg} (a parte pode ter sido cobrada; não repetimos automaticamente)`, { resumable: false });
        } else if (e instanceof ElevenLabsError && e.retryable && job.attempts < PODCAST_MAX_ATTEMPTS) {
          await podcast.failPodcastJob(db, job.id, msg, { retry: true });
          log(`[podcast] ${job.id} ${msg}; volta para a fila (tentativa ${job.attempts})`);
        } else {
          // recusa antes de cobrar (400, voz inválida…) ou tentativas esgotadas: as partes guardadas ficam
          await podcast.failPodcastJob(db, job.id, msg, { resumable: true });
        }
        return;
      }
      // 4) guarda ANTES de qualquer outra coisa (o áudio já foi pago)
      let stored;
      try {
        stored = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'audio', mime: 'audio/mpeg', bytes: res.bytes, createdBy: job.approvedBy, metadata: { coursePodcast: { courseId: job.courseId, jobId: job.id, role: 'part' } } });
      } catch (e) {
        await podcast.failPodcastJob(db, job.id, `parte ${part.index + 1} paga, mas o áudio não pôde ser guardado (${e instanceof Error ? e.message : String(e)}); não repetimos automaticamente`, { resumable: false });
        return;
      }
      await podcast.patchPodcastJobPart(db, job.id, part.index, { assetId: stored.id, ...(res.characterCost !== undefined ? { characterCost: res.characterCost } : {}), ...(res.requestId ? { requestId: res.requestId } : {}), recordedAt: new Date().toISOString() });
      await writeFile(file, res.bytes);
      files.push(file);
      log(`[podcast] ${job.id} parte ${part.index + 1}/${parts.length} gravada (${part.chars} caracteres, custo ${res.characterCost ?? '?'} créditos)`);
    }

    // emenda + volume
    await podcast.setPodcastJobPhase(db, job.id, 'joining');
    const out = path.join(dir, 'podcast.mp3');
    const joined = await joinPodcastAudio({ parts: files, output: out });
    const bytes = new Uint8Array(await readFile(out));
    const asset = await storeWithRetry({ workspaceId: job.workspaceId, kind: 'audio', mime: 'audio/mpeg', bytes, durationSeconds: joined.durationSeconds, transcript: transcriptOf(job), createdBy: job.approvedBy, metadata: { coursePodcast: { courseId: job.courseId, jobId: job.id, role: 'final' }, loudness: { inputI: joined.inputI, outputI: joined.outputI, outputTP: null, changed: true, low: false } } });

    // custo real: as partes pagas por este trabalho (as reaproveitadas não contam)
    const latest = (await podcast.getPodcastJob(db, job.id)) ?? job;
    const paid = latest.parts.filter((p) => p.assetId && !p.reusedFrom);
    const costs = paid.map((p) => p.characterCost).filter((c): c is number => typeof c === 'number');
    const creditsActual = costs.length ? Math.round(costs.reduce((a, c) => a + c, 0)) : null;
    const costActualUsd = estimatePodcastCost(paid.reduce((n, p) => n + p.chars, 0)).usd;

    await podcast.setPodcastJobPhase(db, job.id, 'attaching');
    await attachAudio(latest, asset.id, joined.durationSeconds, false);
    await podcast.finishPodcastJob(db, job.id, { outputAssetId: asset.id, durationSeconds: joined.durationSeconds, costActualUsd, creditsActual });
    log(`[podcast] ${job.id} pronto: ${parts.length} parte(s), ${Math.round(joined.durationSeconds)} s, ${creditsActual ?? '?'} créditos pagos agora`);
  } catch (e) {
    // falhas depois de cada parte guardada não perdem nada pago: retomável (o que estava pago fica no storage)
    const msg = e instanceof Error ? e.message : String(e);
    await podcast.failPodcastJob(db, job.id, msg, { resumable: true });
    console.error(`[podcast] ${job.id} falhou: ${msg}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Gravações na fila (inclusive as que voltaram por 429/5xx): o laço do worker chama a cada poucos segundos. */
export async function dispatchQueuedPodcastJobs(opts: ProcessPodcastOptions = {}) {
  const queued = await podcast.listQueuedPodcastJobs(getDb(), 5);
  for (const j of queued) await processPodcastJob(j.id, opts);
}
