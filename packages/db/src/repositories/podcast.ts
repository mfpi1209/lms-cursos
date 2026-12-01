import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { DbOrTx } from '../client';
import { newId } from '../ids';
import { DomainError } from '../errors';
import * as s from '../schema';
import type { PodcastJobInput, PodcastJobPart } from '../schema/podcast';

export type PodcastJobRow = typeof s.coursePodcastJobs.$inferSelect;
export type { PodcastJobInput, PodcastJobPart };

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === '23505' || (e as { cause?: { code?: string } })?.cause?.code === '23505';

export interface CreatePodcastJobInput {
  workspaceId: string;
  courseId: string;
  scriptHash: string;
  input: PodcastJobInput;
  parts: PodcastJobPart[];
  totalChars: number;
  chargedChars: number;
  costEstimatedUsd: number;
  creditsEstimated: number;
  simulated: boolean;
  /** quem aprovou o gasto (o orçamento mostrado) */
  approvedBy: string;
  approvedAt?: Date;
}

/** Cria a gravação aprovada e avisa o worker (outbox). Uma gravação aberta por curso: outra em andamento = CONFLICT. */
export async function createPodcastJob(db: DbOrTx, input: CreatePodcastJobInput): Promise<PodcastJobRow> {
  const id = newId('pod');
  let row: PodcastJobRow | undefined;
  try {
    [row] = await db
      .insert(s.coursePodcastJobs)
      .values({
        id, workspaceId: input.workspaceId, courseId: input.courseId, scriptHash: input.scriptHash, input: input.input, parts: input.parts,
        totalChars: input.totalChars, chargedChars: input.chargedChars, costEstimatedUsd: input.costEstimatedUsd, creditsEstimated: input.creditsEstimated,
        simulated: input.simulated ? 1 : 0, approvedBy: input.approvedBy, approvedAt: input.approvedAt ?? new Date(),
      })
      .returning();
  } catch (e) {
    if (isUniqueViolation(e)) throw new DomainError('CONFLICT', 'Já existe uma gravação do podcast em andamento para este curso');
    throw e;
  }
  await db.insert(s.outboxEvents).values({ id: newId('obx'), type: 'podcast_job.queued', version: 1, payload: { jobId: id } });
  return row!;
}

export async function getPodcastJob(db: DbOrTx, jobId: string): Promise<PodcastJobRow | null> {
  const [row] = await db.select().from(s.coursePodcastJobs).where(eq(s.coursePodcastJobs.id, jobId)).limit(1);
  return row ?? null;
}

export async function listPodcastJobs(db: DbOrTx, courseId: string, limit = 10): Promise<PodcastJobRow[]> {
  return db.select().from(s.coursePodcastJobs).where(eq(s.coursePodcastJobs.courseId, courseId)).orderBy(desc(s.coursePodcastJobs.createdAt)).limit(limit);
}

export async function latestPodcastJob(db: DbOrTx, courseId: string): Promise<PodcastJobRow | null> {
  return (await listPodcastJobs(db, courseId, 1))[0] ?? null;
}

/**
 * Partes já gravadas no workspace, pela chave (texto + vozes + modelo + formato): a mesma parte nunca é paga duas
 * vezes, nem numa retomada nem numa regravação depois de editar outro trecho. Só partes do mesmo modo (real com
 * real; simulado com simulado).
 */
export async function reusablePodcastParts(db: DbOrTx, input: { workspaceId: string; keys: readonly string[]; simulated: boolean; excludeJobId?: string }): Promise<Map<string, { assetId: string; jobId: string }>> {
  const out = new Map<string, { assetId: string; jobId: string }>();
  if (!input.keys.length) return out;
  const want = new Set(input.keys);
  const rows = await db
    .select({ id: s.coursePodcastJobs.id, parts: s.coursePodcastJobs.parts })
    .from(s.coursePodcastJobs)
    .where(and(eq(s.coursePodcastJobs.workspaceId, input.workspaceId), eq(s.coursePodcastJobs.simulated, input.simulated ? 1 : 0)))
    .orderBy(desc(s.coursePodcastJobs.createdAt))
    .limit(200);
  for (const r of rows) {
    if (r.id === input.excludeJobId) continue;
    for (const p of r.parts ?? []) {
      if (p.assetId && want.has(p.key) && !out.has(p.key)) out.set(p.key, { assetId: p.assetId, jobId: r.id });
    }
  }
  return out;
}

/** Reivindica a gravação (sai de `queued` uma vez só; cancelamento antes prevalece). */
export async function claimPodcastJob(db: DbOrTx, jobId: string): Promise<PodcastJobRow | null> {
  const t = s.coursePodcastJobs;
  const [row] = await db
    .update(t)
    .set({ status: 'running', phase: 'recording', attempts: sql`${t.attempts} + 1`, startedAt: sql`coalesce(${t.startedAt}, now())`, updatedAt: new Date() })
    .where(and(eq(t.id, jobId), eq(t.status, 'queued')))
    .returning();
  return row ?? null;
}

/** Grava o estado de UMA parte (merge atômico no índice), logo depois de guardar o MP3 dela. */
export async function patchPodcastJobPart(db: DbOrTx, jobId: string, index: number, patch: Partial<PodcastJobPart>) {
  if (!Number.isInteger(index) || index < 0) throw new Error(`índice de parte inválido: ${index}`);
  const t = s.coursePodcastJobs;
  const i = sql.raw(String(index));
  await db
    .update(t)
    .set({ parts: sql`jsonb_set(${t.parts}, '{${i}}', (${t.parts}->${i}) || ${JSON.stringify(patch)}::jsonb)`, updatedAt: new Date() })
    .where(eq(t.id, jobId));
}

export async function setPodcastJobPhase(db: DbOrTx, jobId: string, phase: string) {
  const t = s.coursePodcastJobs;
  await db.update(t).set({ phase, updatedAt: new Date() }).where(and(eq(t.id, jobId), eq(t.status, 'running')));
}

/** Fecha com sucesso (só se ainda estiver `running`; nunca sobrescreve um cancelamento). */
export async function finishPodcastJob(db: DbOrTx, jobId: string, patch: { outputAssetId: string; durationSeconds: number; costActualUsd: number; creditsActual: number | null }) {
  const t = s.coursePodcastJobs;
  const now = new Date();
  const [row] = await db
    .update(t)
    .set({ ...patch, status: 'succeeded', phase: 'done', lastError: null, resumable: 0, finishedAt: now, updatedAt: now })
    .where(and(eq(t.id, jobId), eq(t.status, 'running')))
    .returning();
  if (row) await db.insert(s.outboxEvents).values({ id: newId('obx'), type: 'podcast_job.succeeded', version: 1, payload: { jobId, courseId: row.courseId } });
  return row ?? null;
}

/**
 * Falha (só sobre `running`). `retry` = volta para a fila (erro antes de qualquer cobrança deste pedido, como 429 ou
 * 5xx); senão falha definitiva, marcada como retomável quando nada pago se perdeu (as partes guardadas ficam).
 */
export async function failPodcastJob(db: DbOrTx, jobId: string, error: string, opts: { retry?: boolean; resumable?: boolean } = {}) {
  const t = s.coursePodcastJobs;
  const now = new Date();
  if (opts.retry) {
    const [row] = await db.update(t).set({ status: 'queued', phase: 'waiting', lastError: error, updatedAt: now }).where(and(eq(t.id, jobId), eq(t.status, 'running'))).returning();
    return row ?? null;
  }
  const [row] = await db
    .update(t)
    .set({ status: 'failed', phase: 'failed', lastError: error.slice(0, 2000), resumable: opts.resumable ? 1 : 0, finishedAt: now, updatedAt: now })
    .where(and(eq(t.id, jobId), eq(t.status, 'running')))
    .returning();
  if (row) await db.insert(s.outboxEvents).values({ id: newId('obx'), type: 'podcast_job.failed', version: 1, payload: { jobId, error: error.slice(0, 500) } });
  return row ?? null;
}

/** Cancela uma gravação aberta. O worker confere antes de cada parte paga: nada novo é cobrado depois disto. */
export async function cancelPodcastJob(db: DbOrTx, jobId: string) {
  const t = s.coursePodcastJobs;
  const now = new Date();
  const [row] = await db.update(t).set({ status: 'canceled', phase: 'canceled', finishedAt: now, updatedAt: now }).where(and(eq(t.id, jobId), inArray(t.status, ['queued', 'running']))).returning();
  return row ?? null;
}

/**
 * Retoma uma gravação que falhou de modo retomável (ou foi cancelada): volta para a fila e o worker reaproveita as
 * partes já guardadas. Falha depois de uma cobrança sem o áudio guardado NUNCA é retomável (pagaria de novo).
 */
export async function resumePodcastJob(db: DbOrTx, jobId: string) {
  const t = s.coursePodcastJobs;
  const job = await getPodcastJob(db, jobId);
  if (!job) throw new DomainError('NOT_FOUND', 'Gravação não encontrada');
  if (!(job.status === 'canceled' || (job.status === 'failed' && job.resumable === 1))) throw new DomainError('CONFLICT', 'Esta gravação não pode ser retomada: a falha aconteceu depois de uma cobrança sem o áudio guardado. Confira a conta do ElevenLabs antes de gravar de novo.');
  let row: PodcastJobRow | undefined;
  try {
    [row] = await db
      .update(t)
      .set({ status: 'queued', phase: 'waiting', lastError: null, resumable: 0, attempts: 0, finishedAt: null, updatedAt: new Date() })
      .where(and(eq(t.id, jobId), inArray(t.status, ['failed', 'canceled'])))
      .returning();
  } catch (e) {
    if (isUniqueViolation(e)) throw new DomainError('CONFLICT', 'Já existe outra gravação do podcast em andamento para este curso');
    throw e;
  }
  if (!row) throw new DomainError('CONFLICT', 'A gravação mudou de estado; atualize a página');
  await db.insert(s.outboxEvents).values({ id: newId('obx'), type: 'podcast_job.queued', version: 1, payload: { jobId, resume: true } });
  return row;
}

/** Gravações na fila (o worker também as pega no laço, caso o aviso do outbox se perca). */
export async function listQueuedPodcastJobs(db: DbOrTx, limit = 5): Promise<PodcastJobRow[]> {
  return db.select().from(s.coursePodcastJobs).where(eq(s.coursePodcastJobs.status, 'queued')).orderBy(s.coursePodcastJobs.updatedAt).limit(limit);
}

/** Gravação em `running` parada há muito tempo (worker reiniciado): falha retomável, sem perder as partes. */
export async function sweepStalePodcastJobs(db: DbOrTx, maxAgeMs: number) {
  const t = s.coursePodcastJobs;
  const now = new Date();
  return db
    .update(t)
    .set({ status: 'failed', phase: 'failed', lastError: 'gravação interrompida (worker reiniciado?); retome para continuar das partes já guardadas', resumable: 1, finishedAt: now, updatedAt: now })
    .where(and(eq(t.status, 'running'), lt(t.updatedAt, new Date(now.getTime() - maxAgeMs))))
    .returning({ id: t.id });
}

/** Gasto do podcast desde `since` (só real, não cancelado): entra no teto de 24 h de mídia. */
export async function podcastSpendSince(db: DbOrTx, input: { workspaceId: string; courseId?: string; since: Date }) {
  const t = s.coursePodcastJobs;
  const conds = [eq(t.workspaceId, input.workspaceId), eq(t.simulated, 0), gte(t.createdAt, input.since), sql`${t.status} <> 'canceled'`];
  if (input.courseId) conds.push(eq(t.courseId, input.courseId));
  const zero = { actualUsd: 0, estimatedUsd: 0, openEstimatedUsd: 0, committedUsd: 0, items: 0, openItems: 0 };
  let rows;
  try {
    rows = await db
    .select({
      actual: sql<number>`coalesce(sum(${t.costActualUsd}), 0)`,
      estimated: sql<number>`coalesce(sum(${t.costEstimatedUsd}), 0)`,
      openEstimated: sql<number>`coalesce(sum(case when ${t.status} in ('queued','running') then ${t.costEstimatedUsd} else 0 end), 0)`,
      committed: sql<number>`coalesce(sum(coalesce(${t.costActualUsd}, ${t.costEstimatedUsd}, 0)), 0)`,
      items: sql<number>`count(*)`,
      openItems: sql<number>`count(*) filter (where ${t.status} in ('queued','running'))`,
    })
    .from(t)
    .where(and(...conds));
  } catch (e) {
    // banco sem a migração 0030 (tabela ausente): sem gasto de podcast, o teto do vídeo continua funcionando
    const code = (e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
    if (code === '42P01') return zero;
    throw e;
  }
  const row = rows[0];
  const n = (v: unknown) => Number(v ?? 0) || 0;
  return { actualUsd: n(row?.actual), estimatedUsd: n(row?.estimated), openEstimatedUsd: n(row?.openEstimated), committedUsd: n(row?.committed), items: n(row?.items), openItems: n(row?.openItems) };
}

/** O que o estúdio vê de uma gravação (sem as entradas completas). */
export function publicPodcastJob(r: PodcastJobRow) {
  const parts = r.parts ?? [];
  return {
    id: r.id,
    status: r.status,
    phase: r.phase,
    scriptHash: r.scriptHash,
    simulated: r.simulated === 1,
    totalChars: r.totalChars,
    chargedChars: r.chargedChars,
    costEstimatedUsd: r.costEstimatedUsd,
    creditsEstimated: r.creditsEstimated,
    costActualUsd: r.costActualUsd,
    creditsActual: r.creditsActual,
    parts: { total: parts.length, recorded: parts.filter((p) => p.assetId).length, reused: parts.filter((p) => p.reusedFrom).length },
    outputAssetId: r.outputAssetId,
    durationSeconds: r.durationSeconds,
    lastError: r.lastError,
    resumable: r.resumable === 1 || r.status === 'canceled',
    approvedBy: r.approvedBy,
    approvedAt: r.approvedAt,
    createdAt: r.createdAt,
    finishedAt: r.finishedAt,
  };
}
export type PublicPodcastJob = ReturnType<typeof publicPodcastJob>;
