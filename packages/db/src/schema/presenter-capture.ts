import { pgTable, text, timestamp, jsonb, real, index } from 'drizzle-orm/pg-core';
import { user } from './auth';
import { workspaces } from './identity';
import { assets } from './media';

/**
 * Poses pedidas na captura (as mesmas do teste no Kairogen): frente, três quartos, os dois perfis e o rosto levemente
 * para cima; `extra` é a sexta foto, livre.
 */
export const PRESENTER_CAPTURE_POSES = ['front', 'three_quarter', 'profile_left', 'profile_right', 'up', 'extra'] as const;
export type PresenterCapturePose = (typeof PRESENTER_CAPTURE_POSES)[number];

/**
 * `awaiting_generation` é o único estado gravado neste incremento (só captura). Os outros existem para o passo
 * seguinte (avatar no HeyGen + voz clonada no ElevenLabs), que ainda não foi implementado.
 */
export const PRESENTER_CAPTURE_STATUSES = ['awaiting_generation', 'generating', 'ready', 'failed'] as const;
export type PresenterCaptureStatus = (typeof PRESENTER_CAPTURE_STATUSES)[number];

/** Quem deu o aceite na tela: a própria pessoa, ou um editor registrando em nome dela. */
export const PRESENTER_CONSENT_MODES = ['self', 'on_behalf'] as const;
export type PresenterConsentMode = (typeof PRESENTER_CONSENT_MODES)[number];

/** Limites da captura, conferidos no servidor (rota) e de novo no repositório. */
export const PRESENTER_CAPTURE_LIMITS = {
  photosMin: 3,
  photosMax: 6,
  voiceMinSeconds: 10,
  voiceMaxSeconds: 120,
  nameMax: 40,
  consentNameMin: 5,
  consentNameMax: 120,
} as const;

export interface PresenterCapturePhoto {
  assetId: string;
  pose: PresenterCapturePose;
}

/**
 * Reservado para o passo seguinte (NÃO preenchido neste incremento): o que foi criado em cada fornecedor a partir
 * desta captura. Fica aqui porque apagar a captura terá de apagar também o avatar e a voz clonada lá fora.
 */
export interface PresenterCaptureGeneration {
  heygen?: { avatarGroupId?: string; lookIds?: string[]; referenceAssetIds?: string[] };
  elevenlabs?: { voiceId?: string };
  /** modelo de instrutor criado na biblioteca (`library_templates.key`) */
  presenterKey?: string;
  simulated?: boolean;
  approvedBy?: string;
  approvedAt?: string;
  error?: string;
}

/**
 * Captura de um apresentador REAL: fotos do rosto + amostra de voz + o registro da autorização. Rosto e voz são dados
 * pessoais sensíveis (biometria): a linha só existe com o aceite do termo, e apagar a captura apaga os arquivos, os
 * assets e esta linha (`presenterCaptures.deleteCapture`). Os arquivos ficam em `assets` com
 * `metadata.presenterCapture`, fora da biblioteca de mídia comum e lidos só por quem edita.
 */
export const presenterCaptures = pgTable(
  'presenter_captures',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
    /** nome que aparece no vídeo (letreiro) */
    name: text('name').notNull(),
    status: text('status').$type<PresenterCaptureStatus>().notNull().default('awaiting_generation'),
    /** de 3 a 6 fotos, na ordem da tela */
    photos: jsonb('photos').$type<PresenterCapturePhoto[]>().notNull(),
    voiceAssetId: text('voice_asset_id').notNull().references(() => assets.id),
    /** duração medida no servidor (10 s a 2 min) */
    voiceDurationSeconds: real('voice_duration_seconds').notNull(),
    /** nome completo de quem autorizou o uso do rosto e da voz */
    consentName: text('consent_name').notNull(),
    consentMode: text('consent_mode').$type<PresenterConsentMode>().notNull(),
    consentAt: timestamp('consent_at', { withTimezone: true }).notNull(),
    /** versão do texto do termo aceito e o sha256 desse texto (prova de qual texto foi mostrado) */
    consentTermVersion: text('consent_term_version').notNull(),
    consentTermSha256: text('consent_term_sha256').notNull(),
    /** conta da equipe que fez o registro (a própria pessoa, se `consentMode = self`) */
    registeredBy: text('registered_by').notNull().references(() => user.id),
    generation: jsonb('generation').$type<PresenterCaptureGeneration>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('presenter_captures_workspace_idx').on(t.workspaceId, t.createdAt)],
);
