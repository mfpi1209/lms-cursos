import { pgTable, text, timestamp, integer, jsonb, index, real, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { PodcastVideoCutPlan, PodcastVideoMethod, PodcastVideoTakePlan, PodcastVideoTurn, PodcastVideoWideSource } from '@lms/course-schema';
import { user } from './auth';
import { courses } from './authoring';
import { workspaces } from './identity';
import { assets } from './media';

/**
 * Produção do podcast em VÍDEO do curso (um trabalho por episódio produzido). Tem tabela própria, como a gravação do
 * podcast em áudio: o trabalho passa por DUAS aprovações de gasto, uma por etapa paga.
 *
 * Etapas (`stage`, o que o worker faz quando o trabalho está na fila):
 * - `audio`: grava o diálogo com o tempo de cada fala (ElevenLabs), monta o áudio-mestre, calcula as vezes de fala, o
 *   plano de cortes e as tomadas, e gera a PRÉVIA de montagem (sem custo). Termina em `awaiting_approval`, com o
 *   orçamento exato do vídeo;
 * - `video`: depois da segunda aprovação, gera as tomadas no HeyGen (e o clipe da dupla, se pedido), baixa, monta o
 *   episódio e termina em `succeeded`;
 * - `edit`: remonta sem custo (novo sorteio de cortes ou outras opções) com as tomadas que já existem.
 *
 * Estados (`status`): queued | running | awaiting_approval | succeeded | failed | canceled.
 * Fase visível (`phase`): waiting | recording | planning | preview | review | submitting | generating | editing |
 * done | failed | canceled. Na fase `generating` o trabalho fica `running` sem ninguém preso nele: o worker consulta o
 * HeyGen a cada poucos segundos.
 */

export const PODCAST_VIDEO_JOB_STATUSES = ['queued', 'running', 'awaiting_approval', 'succeeded', 'failed', 'canceled'] as const;
export type PodcastVideoJobStatus = (typeof PODCAST_VIDEO_JOB_STATUSES)[number];
export const PODCAST_VIDEO_JOB_STAGES = ['audio', 'video', 'edit'] as const;
export type PodcastVideoJobStage = (typeof PODCAST_VIDEO_JOB_STAGES)[number];
/** estados em que o trabalho ainda ocupa a vaga do curso (no máximo um por curso) */
export const PODCAST_VIDEO_OPEN_STATUSES = ['queued', 'running', 'awaiting_approval'] as const;

/** Um apresentador do episódio, congelado na aprovação (modelo da biblioteca, voz e o visual do close). */
export interface PodcastVideoPresenterRef {
  /** chave do modelo de instrutor na biblioteca */
  templateKey: string;
  name: string;
  pronoun: 'she' | 'he' | 'they';
  /** voz do ElevenLabs */
  voiceId: string;
  voiceName?: string;
  /** visual (look) do HeyGen usado no close: sentado, em close, com o cenário do próprio visual */
  lookId: string;
  lookLabel?: string;
  /** apresentador REAL (rosto e voz de pessoa que autorizou): a captura com a autorização registrada */
  real: boolean;
  captureId?: string;
}

export interface PodcastVideoJobOptions {
  /** espiadas em quem ouve */
  reactions: boolean;
  /** aviso "Apresentadores gerados por IA" no vídeo */
  aiNotice: boolean;
  /** a pergunta do episódio em letreiro na abertura */
  titleCard: boolean;
  resolution: '720p' | '1080p';
}

/** O que fica congelado no trabalho na primeira aprovação. */
export interface PodcastVideoJobInput {
  /** impressão das falas aprovadas (`podcastScriptHash`) */
  scriptHash: string;
  titulo: string;
  pergunta: string | null;
  /** falas do roteiro aprovado (id, quem, texto), na ordem */
  lines: Array<{ id: string; quem: 'A' | 'B'; texto: string }>;
  modelId: string;
  outputFormat: string;
  presenters: { A: PodcastVideoPresenterRef; B: PodcastVideoPresenterRef };
  method: PodcastVideoMethod;
  wide: PodcastVideoWideSource;
  options: PodcastVideoJobOptions;
  /** sorteio dos cortes (muda numa reedição) */
  seed: number;
  /** duração estimada (s) antes de gravar */
  estimatedSeconds: number;
  /** ensaio sem custo pedido pelo autor (simulado mesmo com os provedores pagos ligados) */
  rehearsal: boolean;
}

/** Uma entrada do pedido ao diálogo (o que foi enviado). */
export interface PodcastVideoPartInput {
  text: string;
  voice_id: string;
  falaIds: string[];
}

/** Trecho de voz devolvido pelo ElevenLabs para uma parte (tempos relativos ao início da parte). */
export interface PodcastVideoPartSegment {
  voiceId: string;
  start: number;
  end: number;
  inputIndex: number;
}

/** Plano e estado de uma parte do áudio (um pedido pago de até 2.000 caracteres, com o tempo de cada fala). */
export interface PodcastVideoPart {
  index: number;
  /** chave de reaproveitamento: textos, vozes, modelo e formato (pedido com tempos) */
  key: string;
  chars: number;
  falaIds: string[];
  inputs: PodcastVideoPartInput[];
  /** resposta BRUTA (JSON com o áudio e os tempos), guardada antes de interpretar: nunca se paga duas vezes */
  rawAssetId?: string;
  /** MP3 da parte */
  assetId?: string;
  segments?: PodcastVideoPartSegment[];
  characterCost?: number;
  requestId?: string;
  /** parte reaproveitada de outro trabalho (não foi paga neste) */
  reusedFrom?: string;
  recordedAt?: string;
}

export type PodcastVideoTakeStatus = 'planned' | 'submitted' | 'completed' | 'failed';

/** Uma tomada de avatar (HeyGen): o apresentador falando/ouvindo numa janela do episódio. */
export interface PodcastVideoTake extends PodcastVideoTakePlan {
  /** chave de reaproveitamento: visual, motor, resolução e o áudio exato enviado */
  key: string;
  status: PodcastVideoTakeStatus;
  /** quantas vezes foi refeita (entra na chave de idempotência do pedido) */
  retake: number;
  /** áudio da janela já enviado ao HeyGen (asset de lá) */
  heygenAudioAssetId?: string;
  /** vídeo pedido ao HeyGen (gravado ANTES de qualquer outra coisa depois do pedido) */
  videoId?: string;
  submittedAt?: string;
  /** vídeo baixado e guardado */
  assetId?: string;
  durationSeconds?: number;
  reusedFrom?: string;
  error?: string;
}

/** Clipe mudo da dupla para o plano aberto (`wide: 'bank'`). */
export interface PodcastVideoWideClip {
  key: string;
  seconds: number;
  status: PodcastVideoTakeStatus;
  /** quantas vezes foi refeito (entra na chave de idempotência do pedido) */
  retake?: number;
  videoId?: string;
  submittedAt?: string;
  assetId?: string;
  reusedFrom?: string;
  error?: string;
}

export interface PodcastVideoQuoteSnapshot {
  takeSeconds: number;
  wideBankSeconds: number;
  videoUsd: number;
  wideUsd: number;
  totalUsd: number;
  computedAt: string;
}

/** O que o worker vai acumulando no trabalho. */
export interface PodcastVideoJobState {
  audio?: {
    /** áudio-mestre do episódio (MP3, com o silêncio de entrada e de saída, volume nivelado) */
    masterAssetId: string;
    durationSeconds: number;
    turns: PodcastVideoTurn[];
    /** legendas (WebVTT) do episódio */
    captionsAssetId?: string;
  };
  cut?: PodcastVideoCutPlan;
  takes?: PodcastVideoTake[];
  wideClips?: PodcastVideoWideClip[];
  /** prévia de montagem (sem custo): o áudio real com cartões no lugar dos apresentadores */
  previewAssetId?: string;
  /** orçamento exato da etapa de vídeo, calculado depois do áudio */
  videoQuote?: PodcastVideoQuoteSnapshot;
  /** segunda aprovação de gasto (etapa de vídeo) */
  videoApproval?: { by: string; at: string; usd: number };
  /** quantas vezes foi remontado */
  edits?: number;
}

export const coursePodcastVideoJobs = pgTable(
  'course_podcast_video_jobs',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    courseId: text('course_id').notNull().references(() => courses.id, { onDelete: 'cascade' }),
    status: text('status').$type<PodcastVideoJobStatus>().notNull().default('queued'),
    stage: text('stage').$type<PodcastVideoJobStage>().notNull().default('audio'),
    phase: text('phase').notNull().default('waiting'),
    scriptHash: text('script_hash').notNull(),
    input: jsonb('input').$type<PodcastVideoJobInput>().notNull(),
    parts: jsonb('parts').$type<PodcastVideoPart[]>().notNull().default([]),
    state: jsonb('state').$type<PodcastVideoJobState>().notNull().default({}),
    totalChars: integer('total_chars').notNull().default(0),
    chargedChars: integer('charged_chars').notNull().default(0),
    /** soma do que foi aprovado até agora (áudio na criação; mais o vídeo na segunda aprovação) */
    costEstimatedUsd: real('cost_estimated_usd'),
    costActualUsd: real('cost_actual_usd'),
    /** soma do cabeçalho `character-cost` das partes pagas neste trabalho */
    creditsActual: integer('credits_actual'),
    /** 1 quando simulado (modo de demonstração ou ensaio), nunca cobrado */
    simulated: integer('simulated').notNull().default(0),
    outputAssetId: text('output_asset_id').references(() => assets.id),
    durationSeconds: real('duration_seconds'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    /** a falha pode ser retomada sem risco de pagar de novo (o que foi pago está guardado) */
    resumable: integer('resumable').notNull().default(0),
    /** quem aprovou o primeiro gasto (áudio) */
    approvedBy: text('approved_by').notNull().references(() => user.id),
    approvedAt: timestamp('approved_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('course_podcast_video_jobs_course_idx').on(t.courseId, t.createdAt),
    index('course_podcast_video_jobs_status_idx').on(t.status),
    // no máximo uma produção aberta por curso
    uniqueIndex('course_podcast_video_jobs_open_uq').on(t.courseId).where(sql`status in ('queued','running','awaiting_approval')`),
  ],
);
