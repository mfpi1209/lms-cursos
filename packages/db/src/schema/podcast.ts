import { pgTable, text, timestamp, integer, jsonb, pgEnum, index, real, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { user } from './auth';
import { courses } from './authoring';
import { workspaces } from './identity';
import { assets } from './media';

export const podcastJobStatusEnum = pgEnum('podcast_job_status', ['queued', 'running', 'succeeded', 'failed', 'canceled']);

/** Uma linha do pedido ao Text to Dialogue (o que foi enviado). */
export interface PodcastJobInputLine {
  text: string;
  voice_id: string;
  falaIds: string[];
}

/** Plano e estado de uma parte (um pedido pago de até 2.000 caracteres). */
export interface PodcastJobPart {
  index: number;
  /** chave de reaproveitamento: hash dos textos, vozes, modelo e formato */
  key: string;
  chars: number;
  falaIds: string[];
  inputs: PodcastJobInputLine[];
  /** MP3 da parte guardado no storage (gravado ANTES de pedir a parte seguinte) */
  assetId?: string;
  /** créditos cobrados (cabeçalho `character-cost`) */
  characterCost?: number;
  requestId?: string;
  /** parte reaproveitada de outro trabalho (não foi paga neste) */
  reusedFrom?: string;
  recordedAt?: string;
}

/** O que fica congelado no trabalho no momento da aprovação do gasto. */
export interface PodcastJobInput {
  /** impressão das falas aprovadas (`podcastScriptHash`) */
  scriptHash: string;
  modelId: string;
  outputFormat: string;
  voices: { A: string; B: string };
  voiceNames?: { A?: string; B?: string };
  /** falas do roteiro aprovado (id, quem, texto), na ordem */
  lines: Array<{ id: string; quem: 'A' | 'B'; texto: string }>;
  /** duração estimada (s), usada no silêncio do modo de demonstração */
  estimatedSeconds: number;
}

/**
 * Trabalhos de gravação do podcast do curso (um por gravação aprovada). Os `media_jobs` são por cena; o podcast é
 * por curso e gravado em partes, então tem tabela própria: estado, partes (com a chave de reaproveitamento de cada
 * uma), custo estimado e real, quem aprovou o gasto e quando. No máximo um trabalho aberto por curso.
 */
export const coursePodcastJobs = pgTable(
  'course_podcast_jobs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    courseId: text('course_id').notNull().references(() => courses.id, { onDelete: 'cascade' }),
    status: podcastJobStatusEnum('status').notNull().default('queued'),
    /** etapa visível ao autor: waiting|recording|joining|attaching|done|failed|canceled */
    phase: text('phase').notNull().default('waiting'),
    provider: text('provider').notNull().default('elevenlabs'),
    scriptHash: text('script_hash').notNull(),
    input: jsonb('input').$type<PodcastJobInput>().notNull(),
    parts: jsonb('parts').$type<PodcastJobPart[]>().notNull().default([]),
    /** caracteres somados do roteiro e os que serão cobrados (partes não reaproveitadas) */
    totalChars: integer('total_chars').notNull().default(0),
    chargedChars: integer('charged_chars').notNull().default(0),
    costEstimatedUsd: real('cost_estimated_usd'),
    creditsEstimated: integer('credits_estimated'),
    costActualUsd: real('cost_actual_usd'),
    /** soma do cabeçalho `character-cost` das partes pagas neste trabalho */
    creditsActual: integer('credits_actual'),
    /** true quando simulado (modo de demonstração), nunca cobrado */
    simulated: integer('simulated').notNull().default(0),
    outputAssetId: text('output_asset_id').references(() => assets.id),
    durationSeconds: real('duration_seconds'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    /** a falha pode ser retomada sem risco de pagar de novo (partes guardadas são reaproveitadas) */
    resumable: integer('resumable').notNull().default(0),
    approvedBy: text('approved_by').notNull().references(() => user.id),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('course_podcast_jobs_course_idx').on(t.courseId, t.createdAt),
    index('course_podcast_jobs_status_idx').on(t.status),
    // no máximo uma gravação aberta por curso
    uniqueIndex('course_podcast_jobs_open_uq').on(t.courseId).where(sql`status in ('queued','running')`),
  ],
);
