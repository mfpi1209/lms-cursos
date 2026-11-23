import { and, desc, eq, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';
import type { DbOrTx } from '../client';
import { newId } from '../ids';
import { DomainError } from '../errors';
import * as s from '../schema';
import type {
  PodcastVideoJobInput,
  PodcastVideoJobStage,
  PodcastVideoJobState,
  PodcastVideoPart,
  PodcastVideoQuoteSnapshot,
  PodcastVideoTake,
  PodcastVideoWideClip,
} from '../schema/podcast-video';

/**
 * Produção do podcast em vídeo (`course_podcast_video_jobs`). Ver o cabeçalho do esquema para as etapas e os estados.
 * Regras que valem em todas as funções:
 * - toda troca de estado confere o estado de origem (um cancelamento nunca é sobrescrito);
 * - o que foi pago é anotado no trabalho assim que é guardado (parte do áudio, id do vídeo pedido, vídeo baixado),
 *   com atualização atômica no JSON, para que uma retomada nunca pague de novo.
 */

export type PodcastVideoJobRow = typeof s.coursePodcastVideoJobs.$inferSelect;
export type { PodcastVideoJobInput, PodcastVideoJobState, PodcastVideoPart, PodcastVideoTake, PodcastVideoWideClip };

const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === '23505' || (e as { cause?: { code?: string } })?.cause?.code === '23505';
const isMissingTable = (e: unknown) => ((e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code) === '42P01';
const t = s.coursePodcastVideoJobs;
const QUEUED_EVENT = 'podcast_video_job.queued';

async function notifyQueued(db: DbOrTx, jobId: string, stage: PodcastVideoJobStage) {
  await db.insert(s.outboxEvents).values({ id: newId('obx'), type: QUEUED_EVENT, version: 1, payload: { jobId, stage } });
}

export interface CreatePodcastVideoJobInput {
  workspaceId: string;
  courseId: string;
  scriptHash: string;
  input: PodcastVideoJobInput;
  parts: PodcastVideoPart[];
  totalChars: number;
  chargedChars: number;
  /** orçamento da etapa de áudio (o que esta primeira aprovação cobre) */
  costEstimatedUsd: number;
  simulated: boolean;
  approvedBy: string;
  approvedAt?: Date;
}

/** Cria a produção com a primeira aprovação (áudio) e avisa o worker. Uma produção aberta por curso: outra = CONFLICT. */
export async function createPodcastVideoJob(db: DbOrTx, input: CreatePodcastVideoJobInput): Promise<PodcastVideoJobRow> {
  const id = newId('pvid');
  let row: PodcastVideoJobRow | undefined;
  try {
    [row] = await db
      .insert(t)
      .values({
        id, workspaceId: input.workspaceId, courseId: input.courseId, scriptHash: input.scriptHash, input: input.input, parts: input.parts, state: {},
        totalChars: input.totalChars, chargedChars: input.chargedChars, costEstimatedUsd: input.costEstimatedUsd,
        simulated: input.simulated ? 1 : 0, approvedBy: input.approvedBy, approvedAt: input.approvedAt ?? new Date(),
      })
      .returning();
  } catch (e) {
    if (isUniqueViolation(e)) throw new DomainError('CONFLICT', 'Já existe uma produção do podcast em vídeo em andamento para este curso');
    throw e;
  }
  await notifyQueued(db, id, 'audio');
  return row!;
}

export async function getPodcastVideoJob(db: DbOrTx, jobId: string): Promise<PodcastVideoJobRow | null> {
  const [row] = await db.select().from(t).where(eq(t.id, jobId)).limit(1);
  return row ?? null;
}

export async function listPodcastVideoJobs(db: DbOrTx, courseId: string, limit = 10): Promise<PodcastVideoJobRow[]> {
  return db.select().from(t).where(eq(t.courseId, courseId)).orderBy(desc(t.createdAt)).limit(limit);
}

/**
 * Partes do áudio já gravadas no workspace, pela chave: a mesma parte nunca é paga duas vezes. Só do mesmo modo
 * (real com real; simulado com simulado) e só partes completas (resposta bruta guardada, com os tempos).
 */
export async function reusablePodcastVideoParts(db: DbOrTx, input: { workspaceId: string; keys: readonly string[]; simulated: boolean; excludeJobId?: string }): Promise<Map<string, { part: PodcastVideoPart; jobId: string }>> {
  const out = new Map<string, { part: PodcastVideoPart; jobId: string }>();
  if (!input.keys.length) return out;
  const want = new Set(input.keys);
  const rows = await db.select({ id: t.id, parts: t.parts }).from(t).where(and(eq(t.workspaceId, input.workspaceId), eq(t.simulated, input.simulated ? 1 : 0))).orderBy(desc(t.createdAt)).limit(200);
  for (const r of rows) {
    if (r.id === input.excludeJobId) continue;
    for (const p of r.parts ?? []) {
      if (p.assetId && p.segments?.length && want.has(p.key) && !out.has(p.key)) out.set(p.key, { part: p, jobId: r.id });
    }
  }
  return out;
}

/** Tomadas e clipes da dupla já gerados no workspace, pela chave (mesmo visual, motor e áudio): reaproveitados sem custo. */
export async function reusablePodcastVideoClips(db: DbOrTx, input: { workspaceId: string; keys: readonly string[]; simulated: boolean; excludeJobId?: string }): Promise<Map<string, { assetId: string; durationSeconds?: number; jobId: string }>> {
  const out = new Map<string, { assetId: string; durationSeconds?: number; jobId: string }>();
  if (!input.keys.length) return out;
  const want = new Set(input.keys);
  const rows = await db.select({ id: t.id, state: t.state }).from(t).where(and(eq(t.workspaceId, input.workspaceId), eq(t.simulated, input.simulated ? 1 : 0))).orderBy(desc(t.createdAt)).limit(200);
  for (const r of rows) {
    if (r.id === input.excludeJobId) continue;
    for (const c of [...(r.state?.takes ?? []), ...(r.state?.wideClips ?? [])]) {
      if (c.assetId && want.has(c.key) && !out.has(c.key)) out.set(c.key, { assetId: c.assetId, durationSeconds: 'durationSeconds' in c ? c.durationSeconds : undefined, jobId: r.id });
    }
  }
  return out;
}

const FIRST_PHASE: Record<PodcastVideoJobStage, string> = { audio: 'recording', video: 'submitting', edit: 'editing' };

/** Reivindica o trabalho (sai de `queued` uma vez só; um cancelamento antes prevalece). */
export async function claimPodcastVideoJob(db: DbOrTx, jobId: string): Promise<PodcastVideoJobRow | null> {
  const pre = await getPodcastVideoJob(db, jobId);
  if (!pre || pre.status !== 'queued') return null;
  const [row] = await db
    .update(t)
    .set({ status: 'running', phase: FIRST_PHASE[pre.stage], attempts: sql`${t.attempts} + 1`, startedAt: sql`coalesce(${t.startedAt}, now())`, updatedAt: new Date() })
    .where(and(eq(t.id, jobId), eq(t.status, 'queued')))
    .returning();
  return row ?? null;
}

/** Grava o estado de UMA parte do áudio (merge atômico no índice), logo depois de guardar o que foi pago. */
export async function patchPodcastVideoPart(db: DbOrTx, jobId: string, index: number, patch: Partial<PodcastVideoPart>) {
  if (!Number.isInteger(index) || index < 0) throw new Error(`índice de parte inválido: ${index}`);
  const i = sql.raw(String(index));
  await db.update(t).set({ parts: sql`jsonb_set(${t.parts}, '{${i}}', (${t.parts}->${i}) || ${JSON.stringify(patch)}::jsonb)`, updatedAt: new Date() }).where(eq(t.id, jobId));
}

/** Junta campos de primeiro nível no estado (`state || patch`): áudio, plano de cortes, tomadas, prévia, orçamento. */
export async function patchPodcastVideoState(db: DbOrTx, jobId: string, patch: Partial<PodcastVideoJobState>) {
  await db.update(t).set({ state: sql`${t.state} || ${JSON.stringify(patch)}::jsonb`, updatedAt: new Date() }).where(eq(t.id, jobId));
}

/** Grava o estado de UMA tomada (merge atômico no índice de `state.takes`). */
export async function patchPodcastVideoTake(db: DbOrTx, jobId: string, index: number, patch: Partial<PodcastVideoTake>) {
  if (!Number.isInteger(index) || index < 0) throw new Error(`índice de tomada inválido: ${index}`);
  const i = sql.raw(String(index));
  await db.update(t).set({ state: sql`jsonb_set(${t.state}, '{takes,${i}}', (${t.state}->'takes'->${i}) || ${JSON.stringify(patch)}::jsonb)`, updatedAt: new Date() }).where(eq(t.id, jobId));
}

/** Grava o estado de UM clipe da dupla (merge atômico no índice de `state.wideClips`). */
export async function patchPodcastVideoWideClip(db: DbOrTx, jobId: string, index: number, patch: Partial<PodcastVideoWideClip>) {
  if (!Number.isInteger(index) || index < 0) throw new Error(`índice de clipe inválido: ${index}`);
  const i = sql.raw(String(index));
  await db.update(t).set({ state: sql`jsonb_set(${t.state}, '{wideClips,${i}}', (${t.state}->'wideClips'->${i}) || ${JSON.stringify(patch)}::jsonb)`, updatedAt: new Date() }).where(eq(t.id, jobId));
}

/** Muda a fase visível (só enquanto `running`); também serve de sinal de vida para a varredura. */
export async function setPodcastVideoPhase(db: DbOrTx, jobId: string, phase: string) {
  await db.update(t).set({ phase, updatedAt: new Date() }).where(and(eq(t.id, jobId), eq(t.status, 'running')));
}

/**
 * Passa de uma fase para outra de modo atômico (só se ainda estiver `running` NA fase de origem). Devolve o trabalho
 * quando a troca aconteceu; null quando outro ciclo já trocou (assim duas consultas seguidas nunca montam o mesmo
 * episódio duas vezes).
 */
export async function advancePodcastVideoPhase(db: DbOrTx, jobId: string, from: string, to: string): Promise<PodcastVideoJobRow | null> {
  const [row] = await db.update(t).set({ phase: to, updatedAt: new Date() }).where(and(eq(t.id, jobId), eq(t.status, 'running'), eq(t.phase, from))).returning();
  return row ?? null;
}

/**
 * Fim da etapa de áudio: o trabalho para e espera a segunda aprovação, com o orçamento exato do vídeo. O custo real
 * do áudio já fica registrado.
 */
export async function awaitPodcastVideoApproval(db: DbOrTx, jobId: string, patch: { videoQuote: PodcastVideoQuoteSnapshot; costActualUsd: number; creditsActual: number | null; durationSeconds: number }) {
  const [row] = await db
    .update(t)
    .set({
      status: 'awaiting_approval', phase: 'review', lastError: null, resumable: 0, attempts: 0,
      state: sql`${t.state} || ${JSON.stringify({ videoQuote: patch.videoQuote })}::jsonb`,
      costActualUsd: patch.costActualUsd, creditsActual: patch.creditsActual, durationSeconds: patch.durationSeconds, updatedAt: new Date(),
    })
    .where(and(eq(t.id, jobId), eq(t.status, 'running')))
    .returning();
  return row ?? null;
}

/**
 * Segunda aprovação (etapa de vídeo): confere que o valor aprovado é o do orçamento guardado, registra quem aprovou e
 * soma o valor ao comprometido do trabalho, e põe na fila. `usd` diferente do orçamento = CONFLICT (calcule de novo).
 */
export async function approvePodcastVideoStage(db: DbOrTx, jobId: string, input: { approvedBy: string; usd: number; at?: Date }): Promise<PodcastVideoJobRow> {
  const job = await getPodcastVideoJob(db, jobId);
  if (!job) throw new DomainError('NOT_FOUND', 'Produção não encontrada');
  if (job.status !== 'awaiting_approval') throw new DomainError('CONFLICT', 'Esta produção não está esperando a aprovação do vídeo; atualize a página');
  const quote = job.state?.videoQuote;
  if (!quote) throw new DomainError('CONFLICT', 'O orçamento do vídeo ainda não foi calculado');
  if (Math.abs(quote.totalUsd - input.usd) > 0.005) throw new DomainError('CONFLICT', 'O orçamento do vídeo mudou; confira o valor de novo antes de aprovar.', { reason: 'quote_changed' });
  const at = input.at ?? new Date();
  const approval = { by: input.approvedBy, at: at.toISOString(), usd: quote.totalUsd };
  const [row] = await db
    .update(t)
    .set({
      status: 'queued', stage: 'video', phase: 'waiting', attempts: 0, lastError: null, resumable: 0,
      state: sql`${t.state} || ${JSON.stringify({ videoApproval: approval })}::jsonb`,
      costEstimatedUsd: sql`coalesce(${t.costEstimatedUsd}, 0) + ${job.simulated === 1 ? 0 : quote.totalUsd}`,
      updatedAt: at,
    })
    .where(and(eq(t.id, jobId), eq(t.status, 'awaiting_approval')))
    .returning();
  if (!row) throw new DomainError('CONFLICT', 'A produção mudou de estado; atualize a página');
  await notifyQueued(db, jobId, 'video');
  return row;
}

/**
 * Remontagem sem custo: novo sorteio de cortes e/ou outras opções, com as tomadas que já existem. Vale para uma
 * produção pronta. Uma produção aberta por curso: outra em andamento = CONFLICT.
 */
export async function requestPodcastVideoEdit(db: DbOrTx, jobId: string, input: { seed: number; options?: Partial<PodcastVideoJobInput['options']> }): Promise<PodcastVideoJobRow> {
  const job = await getPodcastVideoJob(db, jobId);
  if (!job) throw new DomainError('NOT_FOUND', 'Produção não encontrada');
  if (job.status !== 'succeeded') throw new DomainError('CONFLICT', 'Só dá para remontar um episódio pronto');
  const nextInput: PodcastVideoJobInput = { ...job.input, seed: input.seed, options: { ...job.input.options, ...(input.options ?? {}) } };
  let row: PodcastVideoJobRow | undefined;
  try {
    [row] = await db
      .update(t)
      .set({ status: 'queued', stage: 'edit', phase: 'waiting', attempts: 0, lastError: null, resumable: 0, finishedAt: null, input: nextInput, updatedAt: new Date() })
      .where(and(eq(t.id, jobId), eq(t.status, 'succeeded')))
      .returning();
  } catch (e) {
    if (isUniqueViolation(e)) throw new DomainError('CONFLICT', 'Já existe outra produção do podcast em vídeo em andamento para este curso');
    throw e;
  }
  if (!row) throw new DomainError('CONFLICT', 'A produção mudou de estado; atualize a página');
  await notifyQueued(db, jobId, 'edit');
  return row;
}

/** Fecha com sucesso (só se ainda estiver `running`; nunca sobrescreve um cancelamento). */
export async function finishPodcastVideoJob(db: DbOrTx, jobId: string, patch: { outputAssetId: string; durationSeconds: number; costActualUsd: number }) {
  const now = new Date();
  const [row] = await db
    .update(t)
    .set({ ...patch, status: 'succeeded', phase: 'done', lastError: null, resumable: 0, finishedAt: now, updatedAt: now })
    .where(and(eq(t.id, jobId), eq(t.status, 'running')))
    .returning();
  if (row) await db.insert(s.outboxEvents).values({ id: newId('obx'), type: 'podcast_video_job.succeeded', version: 1, payload: { jobId, courseId: row.courseId } });
  return row ?? null;
}

/**
 * Falha (só sobre `running`). `retry` = volta para a fila na mesma etapa (erro antes de qualquer cobrança do pedido,
 * como 429 ou 5xx); senão falha, marcada como retomável quando nada pago se perdeu.
 */
export async function failPodcastVideoJob(db: DbOrTx, jobId: string, error: string, opts: { retry?: boolean; resumable?: boolean } = {}) {
  const now = new Date();
  if (opts.retry) {
    const [row] = await db.update(t).set({ status: 'queued', phase: 'waiting', lastError: error.slice(0, 2000), updatedAt: now }).where(and(eq(t.id, jobId), eq(t.status, 'running'))).returning();
    return row ?? null;
  }
  const [row] = await db
    .update(t)
    .set({ status: 'failed', phase: 'failed', lastError: error.slice(0, 2000), resumable: opts.resumable ? 1 : 0, finishedAt: now, updatedAt: now })
    .where(and(eq(t.id, jobId), eq(t.status, 'running')))
    .returning();
  if (row) await db.insert(s.outboxEvents).values({ id: newId('obx'), type: 'podcast_video_job.failed', version: 1, payload: { jobId, error: error.slice(0, 500) } });
  return row ?? null;
}

/** Cancela uma produção aberta. O worker confere antes de cada pedido pago: nada novo é cobrado depois disto. */
export async function cancelPodcastVideoJob(db: DbOrTx, jobId: string) {
  const now = new Date();
  const [row] = await db.update(t).set({ status: 'canceled', phase: 'canceled', finishedAt: now, updatedAt: now }).where(and(eq(t.id, jobId), inArray(t.status, ['queued', 'running', 'awaiting_approval']))).returning();
  return row ?? null;
}

/**
 * Retoma uma produção que falhou de modo retomável (ou foi cancelada): volta para a fila NA MESMA ETAPA, e o worker
 * reaproveita o que já está guardado. Uma produção cancelada enquanto esperava a segunda aprovação volta a esperar
 * (nada é gerado sem aprovar de novo).
 */
export async function resumePodcastVideoJob(db: DbOrTx, jobId: string): Promise<PodcastVideoJobRow> {
  const job = await getPodcastVideoJob(db, jobId);
  if (!job) throw new DomainError('NOT_FOUND', 'Produção não encontrada');
  if (!(job.status === 'canceled' || (job.status === 'failed' && job.resumable === 1))) throw new DomainError('CONFLICT', 'Esta produção não pode ser retomada: a falha aconteceu depois de uma cobrança sem o arquivo guardado. Confira as contas do ElevenLabs e do HeyGen antes de produzir de novo.');
  // etapa de vídeo sem a segunda aprovação registrada: volta a esperar a aprovação
  const backToReview = job.stage === 'audio' && !!job.state?.videoQuote && !!job.state?.audio;
  let row: PodcastVideoJobRow | undefined;
  try {
    [row] = await db
      .update(t)
      .set(backToReview
        ? { status: 'awaiting_approval', phase: 'review', lastError: null, resumable: 0, attempts: 0, finishedAt: null, updatedAt: new Date() }
        : { status: 'queued', phase: 'waiting', lastError: null, resumable: 0, attempts: 0, finishedAt: null, updatedAt: new Date() })
      .where(and(eq(t.id, jobId), inArray(t.status, ['failed', 'canceled'])))
      .returning();
  } catch (e) {
    if (isUniqueViolation(e)) throw new DomainError('CONFLICT', 'Já existe outra produção do podcast em vídeo em andamento para este curso');
    throw e;
  }
  if (!row) throw new DomainError('CONFLICT', 'A produção mudou de estado; atualize a página');
  if (!backToReview) await notifyQueued(db, jobId, row.stage);
  return row;
}

/** Trabalhos na fila (o worker também os pega no laço, caso o aviso do outbox se perca). */
export async function listQueuedPodcastVideoJobs(db: DbOrTx, limit = 5): Promise<PodcastVideoJobRow[]> {
  return db.select().from(t).where(eq(t.status, 'queued')).orderBy(t.updatedAt).limit(limit);
}

/** Trabalhos com vídeos em geração no HeyGen (fase `generating`): o worker consulta cada um no laço. */
export async function listGeneratingPodcastVideoJobs(db: DbOrTx, limit = 10): Promise<PodcastVideoJobRow[]> {
  return db.select().from(t).where(and(eq(t.status, 'running'), eq(t.phase, 'generating'))).orderBy(t.updatedAt).limit(limit);
}

/**
 * Trabalho em `running` parado há muito tempo (worker reiniciado): falha retomável, sem perder o que foi pago. A fase
 * `generating` tem prazo próprio e maior (o HeyGen pode demorar); as demais fases são trabalho local do worker.
 */
export async function sweepStalePodcastVideoJobs(db: DbOrTx, input: { maxAgeMs: number; generatingMaxAgeMs: number }) {
  const now = new Date();
  const msg = 'produção interrompida (worker reiniciado ou fornecedor sem resposta); retome para continuar do que já está guardado';
  return db
    .update(t)
    .set({ status: 'failed', phase: 'failed', lastError: msg, resumable: 1, finishedAt: now, updatedAt: now })
    .where(and(
      eq(t.status, 'running'),
      // operadores do drizzle (e não `sql` cru): o driver não aceita Date solto num fragmento `sql`
      or(
        and(ne(t.phase, 'generating'), lt(t.updatedAt, new Date(now.getTime() - input.maxAgeMs))),
        and(eq(t.phase, 'generating'), lt(t.updatedAt, new Date(now.getTime() - input.generatingMaxAgeMs))),
      ),
    ))
    .returning({ id: t.id });
}

/**
 * Gasto do podcast em vídeo desde `since` (só real): entra no teto de 24 h de mídia. A conta é conservadora, porque o
 * que já foi pedido ao fornecedor é cobrado mesmo que a produção pare depois:
 * - pronta: o custo real;
 * - cancelada: o custo real; se a etapa de vídeo já tinha sido aprovada (tomadas podem ter sido pedidas), o maior
 *   entre o real e o aprovado;
 * - aberta, esperando aprovação ou com falha: o maior entre o real e o aprovado.
 */
export async function podcastVideoSpendSince(db: DbOrTx, input: { workspaceId: string; courseId?: string; since: Date }) {
  const conds = [eq(t.workspaceId, input.workspaceId), eq(t.simulated, 0), gte(t.createdAt, input.since)];
  if (input.courseId) conds.push(eq(t.courseId, input.courseId));
  const zero = { actualUsd: 0, estimatedUsd: 0, openEstimatedUsd: 0, committedUsd: 0, items: 0, openItems: 0 };
  let rows;
  try {
    rows = await db
      .select({
        actual: sql<number>`coalesce(sum(${t.costActualUsd}), 0)`,
        estimated: sql<number>`coalesce(sum(${t.costEstimatedUsd}), 0)`,
        openEstimated: sql<number>`coalesce(sum(case when ${t.status} in ('queued','running') then ${t.costEstimatedUsd} else 0 end), 0)`,
        committed: sql<number>`coalesce(sum(case
          when ${t.status} = 'succeeded' then coalesce(${t.costActualUsd}, ${t.costEstimatedUsd}, 0)
          when ${t.status} = 'canceled' and not (${t.state} ? 'videoApproval') then coalesce(${t.costActualUsd}, 0)
          else greatest(coalesce(${t.costActualUsd}, 0), coalesce(${t.costEstimatedUsd}, 0)) end), 0)`,
        items: sql<number>`count(*)`,
        openItems: sql<number>`count(*) filter (where ${t.status} in ('queued','running'))`,
      })
      .from(t)
      .where(and(...conds));
  } catch (e) {
    // banco sem a migração (tabela ausente): sem gasto de podcast em vídeo, o teto do resto continua funcionando
    if (isMissingTable(e)) return zero;
    throw e;
  }
  const row = rows[0];
  const n = (v: unknown) => Number(v ?? 0) || 0;
  return { actualUsd: n(row?.actual), estimatedUsd: n(row?.estimated), openEstimatedUsd: n(row?.openEstimated), committedUsd: n(row?.committed), items: n(row?.items), openItems: n(row?.openItems) };
}

/** O que o estúdio vê de uma produção (sem as entradas completas do pedido). */
export function publicPodcastVideoJob(r: PodcastVideoJobRow) {
  const parts = r.parts ?? [];
  const st = r.state ?? {};
  const takes = st.takes ?? [];
  const wides = st.wideClips ?? [];
  return {
    id: r.id,
    status: r.status,
    stage: r.stage,
    phase: r.phase,
    scriptHash: r.scriptHash,
    simulated: r.simulated === 1,
    rehearsal: r.input.rehearsal === true,
    method: r.input.method,
    wide: r.input.wide,
    options: r.input.options,
    seed: r.input.seed,
    presenters: {
      A: { name: r.input.presenters.A.name, real: r.input.presenters.A.real, lookLabel: r.input.presenters.A.lookLabel ?? null },
      B: { name: r.input.presenters.B.name, real: r.input.presenters.B.real, lookLabel: r.input.presenters.B.lookLabel ?? null },
    },
    totalChars: r.totalChars,
    chargedChars: r.chargedChars,
    costEstimatedUsd: r.costEstimatedUsd,
    costActualUsd: r.costActualUsd,
    creditsActual: r.creditsActual,
    parts: { total: parts.length, recorded: parts.filter((p) => p.assetId).length, reused: parts.filter((p) => p.reusedFrom).length },
    takes: {
      total: takes.length,
      completed: takes.filter((x) => x.assetId).length,
      failed: takes.filter((x) => x.status === 'failed').length,
      reused: takes.filter((x) => x.reusedFrom).length,
      seconds: Math.round(takes.reduce((n, x) => n + Math.max(0, x.to - x.from), 0) * 10) / 10,
    },
    wideClips: { total: wides.length, completed: wides.filter((x) => x.assetId).length },
    audio: st.audio ? { masterAssetId: st.audio.masterAssetId, durationSeconds: st.audio.durationSeconds, captionsAssetId: st.audio.captionsAssetId ?? null, turns: st.audio.turns.length } : null,
    cut: st.cut ? { seed: st.cut.seed, duration: st.cut.duration, shots: st.cut.shots, stats: st.cut.stats, notes: st.cut.notes } : null,
    previewAssetId: st.previewAssetId ?? null,
    videoQuote: st.videoQuote ?? null,
    videoApproval: st.videoApproval ?? null,
    edits: st.edits ?? 0,
    outputAssetId: r.outputAssetId,
    durationSeconds: r.durationSeconds,
    lastError: r.lastError,
    resumable: r.resumable === 1 || r.status === 'canceled',
    approvedBy: r.approvedBy,
    approvedAt: r.approvedAt,
    createdAt: r.createdAt,
    finishedAt: r.finishedAt,
    updatedAt: r.updatedAt,
  };
}
export type PublicPodcastVideoJob = ReturnType<typeof publicPodcastVideoJob>;
