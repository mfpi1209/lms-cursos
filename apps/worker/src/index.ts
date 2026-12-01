import { and, asc, eq, isNull, lt, sql } from 'drizzle-orm';
import { getDb, schema, agent, runMigrations, podcast, podcastVideo } from '@lms/db';
import { aiConfigFromEnv, describeAiMode } from '@lms/ai';
import { describeMediaMode, mediaConfigFromEnv } from '@lms/media';
import { dispatchQueuedJobs, pollRunningJobs, reconcileJob } from './media';
import { processAgentRun } from './agent';
import { dispatchQueuedPodcastJobs, processPodcastJob, PODCAST_RUNNING_MAX_AGE_MS } from './podcast';
import { dispatchQueuedPodcastVideoJobs, pollGeneratingPodcastVideoJobs, processPodcastVideoJob, PODCAST_VIDEO_GENERATING_MAX_AGE_MS, PODCAST_VIDEO_RUNNING_MAX_AGE_MS } from './podcast-video';
import { ingestSource } from './sources';
import { newRetentionState, runRetentionIfDue } from './retention';
import { fanOutOutboxEvent, startWebhookDispatcher } from './webhooks';
import { autoImportCourses } from './course-import';

/**
 * Worker do incremento 1: consumidor idempotente do outbox transacional, por
 * polling. BullMQ/Redis entram quando houver jobs de ingestão/geração/mídia
 * (fases A–C). Sem Redis o produto principal continua funcionando.
 */
const POLL_MS = Number(process.env.OUTBOX_POLL_MS ?? 2000);
const MAX_ATTEMPTS = 5;

type Handler = (payload: Record<string, unknown>) => Promise<void>;

const handlers: Record<string, Handler> = {
  'course.published': async (p) => console.log('[outbox] course.published', p),
  'enrollment.created': async (p) => console.log('[outbox] enrollment.created', p),
  'lesson.completed': async (p) => console.log('[outbox] lesson.completed', p),
  'course.completed': async (p) => console.log('[outbox] course.completed', p),
  'certificate.issued': async (p) => console.log('[outbox] certificate.issued', p),
  'media_job.queued': async () => void (await dispatchQueuedJobs()),
  'media_job.reconcile': async (p) => reconcileJob(String(p.jobId)),
  'media_job.succeeded': async (p) => console.log('[outbox] media_job.succeeded', p),
  'media_job.failed': async (p) => console.log('[outbox] media_job.failed', p),
  'agent_run.queued': async (p) => processAgentRun(String(p.runId)),
  'podcast_job.queued': async (p) => processPodcastJob(String(p.jobId)),
  'podcast_job.succeeded': async (p) => console.log('[outbox] podcast_job.succeeded', p),
  'podcast_job.failed': async (p) => console.log('[outbox] podcast_job.failed', p),
  'podcast_video_job.queued': async (p) => podcastVideoSafe(() => processPodcastVideoJob(String(p.jobId)), undefined),
  'podcast_video_job.succeeded': async (p) => console.log('[outbox] podcast_video_job.succeeded', p),
  'podcast_video_job.failed': async (p) => console.log('[outbox] podcast_video_job.failed', p),
  'source.ingest': async (p) => ingestSource(String(p.sourceId)),
};
const MEDIA_POLL_MS = Number(process.env.MEDIA_POLL_MS ?? 15000);
const SWEEP_MS = 60_000;
const RUN_MAX_AGE_MS = Number(process.env.AGENT_RUN_MAX_AGE_MS ?? 15 * 60 * 1000);
const SOURCE_MAX_AGE_MS = 30 * 60 * 1000;

async function processBatch(): Promise<number> {
  const db = getDb();
  const pending = await db
    .select()
    .from(schema.outboxEvents)
    .where(and(isNull(schema.outboxEvents.processedAt), lt(schema.outboxEvents.attempts, MAX_ATTEMPTS)))
    .orderBy(asc(schema.outboxEvents.createdAt))
    .limit(20);
  // Eventos lentos (chamadas a provedores) rodam em paralelo com limite; os demais em sequência.
  const SLOW = new Set(['agent_run.queued', 'media_job.queued', 'media_job.reconcile', 'source.ingest', 'podcast_job.queued', 'podcast_video_job.queued']);
  const CONCURRENCY = Number(process.env.WORKER_CONCURRENCY ?? 3);
  const slow: typeof pending = [];
  for (const ev of pending) {
    if (SLOW.has(ev.type)) slow.push(ev);
    else await handleOne(ev);
  }
  for (let i = 0; i < slow.length; i += CONCURRENCY) await Promise.all(slow.slice(i, i + CONCURRENCY).map(handleOne));
  return pending.length;
}

async function handleOne(ev: typeof schema.outboxEvents.$inferSelect) {
  const db = getDb();
  // reivindica o evento atomicamente: dois workers nunca processam o mesmo evento
  const claimed = await db
    .update(schema.outboxEvents)
    .set({ processedAt: new Date() })
    .where(and(eq(schema.outboxEvents.id, ev.id), isNull(schema.outboxEvents.processedAt)))
    .returning({ id: schema.outboxEvents.id });
  if (claimed.length === 0) return;
  const handler = handlers[ev.type];
  try {
    if (handler) {
      console.log(`[outbox] ${ev.type} ${ev.id}`);
      await handler(ev.payload);
    } else console.warn(`[outbox] sem handler para ${ev.type}; marcando como processado`);
    // webhooks de saída: só cria as entregas (idempotente); o envio HTTP roda em outro laço, sem atrasar o outbox
    await fanOutOutboxEvent(db, { id: ev.id, type: ev.type, payload: ev.payload, createdAt: ev.createdAt });
  } catch (e) {
    // devolve à fila com tentativa contada
    await db
      .update(schema.outboxEvents)
      .set({ processedAt: null, attempts: sql`${schema.outboxEvents.attempts} + 1`, lastError: String(e) })
      .where(eq(schema.outboxEvents.id, ev.id));
  }
}

/**
 * Aplica as migrações pendentes ao subir (idempotente: as já aplicadas são puladas). Assim um deploy com migração nova
 * não depende de um job manual no painel. `MIGRATE_ON_START=0` desliga. Se falhar, registra e segue: o web não depende
 * do worker, e o erro fica no log para correção.
 */
async function migrateOnStart(): Promise<void> {
  if (process.env.MIGRATE_ON_START === '0') return;
  const url = process.env.DATABASE_URL;
  if (!url) return;
  try {
    await runMigrations(url);
    console.log('[worker] migrações do banco em dia');
  } catch (e) {
    console.error('[worker] FALHA ao aplicar migrações; seguindo sem elas:', e instanceof Error ? e.message : e);
  }
}

let podcastTableWarned = false;
/** Podcast do curso: sem a migração 0030 aplicada (tabela ausente), avisa uma vez e segue o resto do worker. */
async function podcastSafe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
    if (code === '42P01') {
      if (!podcastTableWarned) console.warn('[podcast] tabela course_podcast_jobs ausente: aplique a migração 0030_podcast_do_curso');
      podcastTableWarned = true;
      return fallback;
    }
    throw e;
  }
}

let podcastVideoTableWarned = false;
/** Podcast em vídeo do curso: sem a migração 0031 aplicada (tabela ausente), avisa uma vez e segue o resto do worker. */
async function podcastVideoSafe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
    if (code === '42P01') {
      if (!podcastVideoTableWarned) console.warn('[podcast-video] tabela course_podcast_video_jobs ausente: aplique a migração 0031_podcast_em_video');
      podcastVideoTableWarned = true;
      return fallback;
    }
    throw e;
  }
}

async function main() {
  await migrateOnStart();
  // cursos do pacote público (uma vez; em segundo plano para não atrasar o outbox). Ver course-import.ts
  void autoImportCourses();
  console.log(`[worker] iniciado; polling do outbox a cada ${POLL_MS}ms`);
  // modo resolvido (demo/real), só nomes — nunca chaves
  console.log(`[worker] ${describeAiMode(aiConfigFromEnv())}`);
  console.log(`[worker] ${describeMediaMode(mediaConfigFromEnv())}`);
  let stopping = false;
  const webhookDispatcher = startWebhookDispatcher(getDb());
  process.on('SIGTERM', () => (stopping = true));
  process.on('SIGINT', () => (stopping = true));
  let lastMediaPoll = 0;
  let lastSweep = 0;
  const retentionState = newRetentionState();
  while (!stopping) {
    try {
      if (Date.now() - lastSweep > SWEEP_MS) {
        lastSweep = Date.now();
        const db = getDb();
        const stale = await agent.sweepStaleRuns(db, RUN_MAX_AGE_MS);
        if (stale.length) console.warn(`[sweep] ${stale.length} execução(ões) do agente marcadas como falhas por tempo`);
        const srcs = await db
          .update(schema.sourceDocuments)
          .set({ status: 'failed', error: 'processamento interrompido (worker reiniciado?)', processedAt: new Date() })
          .where(and(eq(schema.sourceDocuments.status, 'processing'), lt(schema.sourceDocuments.createdAt, new Date(Date.now() - SOURCE_MAX_AGE_MS))))
          .returning({ id: schema.sourceDocuments.id });
        if (srcs.length) console.warn(`[sweep] ${srcs.length} fonte(s) marcadas como falhas por tempo`);
        // gravação do podcast parada (worker reiniciado no meio): falha retomável, as partes guardadas ficam
        const pods = await podcastSafe(() => podcast.sweepStalePodcastJobs(db, PODCAST_RUNNING_MAX_AGE_MS), []);
        if (pods.length) console.warn(`[sweep] ${pods.length} gravação(ões) do podcast interrompidas; podem ser retomadas`);
        // produção do podcast em vídeo parada (worker reiniciado, ou HeyGen sem resposta por horas): falha retomável
        const vids = await podcastVideoSafe(() => podcastVideo.sweepStalePodcastVideoJobs(db, { maxAgeMs: PODCAST_VIDEO_RUNNING_MAX_AGE_MS, generatingMaxAgeMs: PODCAST_VIDEO_GENERATING_MAX_AGE_MS }), []);
        if (vids.length) console.warn(`[sweep] ${vids.length} produção(ões) do podcast em vídeo interrompidas; podem ser retomadas`);
      }
      // retenção de dados (LGPD / Marco Civil): diária, nunca lança
      await runRetentionIfDue(retentionState);
      if (Date.now() - lastMediaPoll > MEDIA_POLL_MS) {
        lastMediaPoll = Date.now();
        await pollRunningJobs();
        await dispatchQueuedJobs();
        await podcastSafe(() => dispatchQueuedPodcastJobs(), undefined);
        // podcast em vídeo: consulta os vídeos em geração no HeyGen (baixa e monta) e despacha a fila
        await podcastVideoSafe(() => pollGeneratingPodcastVideoJobs(), undefined);
        await podcastVideoSafe(() => dispatchQueuedPodcastVideoJobs(), undefined);
      }
      const n = await processBatch();
      if (n === 0) await new Promise((r) => setTimeout(r, POLL_MS));
    } catch (e) {
      console.error('[worker] erro no ciclo', e);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }
  await webhookDispatcher.stop();
  console.log('[worker] encerrado');
}

main();
