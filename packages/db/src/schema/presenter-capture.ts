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
 * `awaiting_generation` = só captura. `generating`, `ready` e `failed` acompanham a geração aprovada do avatar
 * (HeyGen) e da voz clonada (ElevenLabs), guardada em `generation`.
 */
export const PRESENTER_CAPTURE_STATUSES = ['awaiting_generation', 'generating', 'ready', 'failed'] as const;
export type PresenterCaptureStatus = (typeof PRESENTER_CAPTURE_STATUSES)[number];

/** Quem deu o aceite na tela: a própria pessoa, ou um editor registrando em nome dela. */
export const PRESENTER_CONSENT_MODES = ['self', 'on_behalf'] as const;
export type PresenterConsentMode = (typeof PRESENTER_CONSENT_MODES)[number];

/**
 * Gravações da voz. São até três, todas no MESMO tom (o dos vídeos), cada uma com um tipo de frase: abertura,
 * explicação e perguntas com fecho. O ElevenLabs recomenda de 1 a 2 minutos de áudio somados, no mesmo estilo; o
 * número de arquivos não importa, e mais de 3 minutos não melhora (documentação consultada em 2026-11-22).
 */
export const PRESENTER_VOICE_TAKES = ['opening', 'explaining', 'asking'] as const;
export type PresenterVoiceTake = (typeof PRESENTER_VOICE_TAKES)[number];

export interface PresenterCaptureVoiceTake {
  assetId: string;
  take: PresenterVoiceTake;
  durationSeconds: number;
}

/** Limites da captura, conferidos no servidor (rota) e de novo no repositório. */
export const PRESENTER_CAPTURE_LIMITS = {
  photosMin: 3,
  photosMax: 6,
  /** cada gravação de voz: de 10 s a 2 min */
  voiceMinSeconds: 10,
  voiceMaxSeconds: 120,
  /** de 1 a 3 gravações, somando no máximo 3 min */
  voiceTakesMax: 3,
  voiceTotalMaxSeconds: 180,
  /** soma recomendada para a voz clonada sair natural (aviso na tela, não é regra) */
  voiceIdealMinSeconds: 60,
  nameMax: 40,
  consentNameMin: 5,
  consentNameMax: 120,
} as const;

export interface PresenterCapturePhoto {
  assetId: string;
  pose: PresenterCapturePose;
}

/** Visual no HeyGen (o avatar pela foto ou uma câmera do estúdio), no formato das câmeras do curso. */
export interface PresenterCaptureLook {
  id: string;
  name: string;
  lookId: string;
  previewUrl?: string;
  nativeFraming: 'medium';
  angle: 'front' | 'left';
  status: 'ready' | 'generating' | 'failed';
  generationId?: string;
  generationPrompt?: string;
  sourceLookId?: string;
  generationError?: string;
  placement?: 'full_frame' | 'center';
  zone?: 'left' | 'right' | 'center';
}

/** Opções da produção do visual (listas fechadas; ver `packages/media/src/presenter-styling.ts`). */
export interface PresenterStylingChoice {
  outfit: string;
  color?: string;
  hair: string;
  beard: string;
  makeup: string;
  lighting: string;
  skin: string;
  note?: string;
}

/**
 * Aprovação de um visual: quem na equipe marcou "a pessoa viu e aprovou este visual", quando, e com quais opções.
 * Sem esta marcação o visual não é usado.
 */
export interface PresenterStylingApproval {
  /** opção escolhida (`PresenterCaptureLook.id`) e o visual no HeyGen */
  optionId: string;
  lookId: string;
  round: number;
  options: PresenterStylingChoice;
  /** conta da equipe que marcou a aprovação da pessoa, e quando */
  confirmedBy: string;
  confirmedAt: string;
  /** versão do termo aceito pela pessoa no momento da aprovação */
  termVersion: string;
  /** troca de visual de um apresentador já pronto */
  restyle: boolean;
}

/**
 * Produção do visual (o "modo vaidade"). `choosing` = parado esperando o autor; `skipped` = seguiu sem; `chosen` =
 * visual escolhido (as câmeras saem dele). As opções ficam no mesmo personagem do HeyGen do avatar pela foto.
 */
export interface PresenterCaptureStyling {
  phase: 'choosing' | 'skipped' | 'chosen';
  round: number;
  looks: PresenterCaptureLook[];
  chosen?: PresenterCaptureLook;
  /** opções e autor do pedido da rodada atual */
  request?: { options: PresenterStylingChoice; count: number; requestedBy: string; requestedAt: string };
}

/**
 * Geração do avatar (HeyGen) e da voz clonada (ElevenLabs) a partir desta captura. Só existe depois da aprovação da
 * ação paga. Guarda o que foi criado em cada fornecedor: apagar a captura apaga também o personagem e a voz lá fora.
 */
export interface PresenterCaptureGeneration {
  /** quem aprovou a ação paga, e quando */
  approvedBy: string;
  approvedAt: string;
  /** modo de demonstração: nada saiu do servidor (ids `sim_*`) */
  simulated: boolean;
  studioKey: string;
  /** papel no letreiro e pronome, pedidos na aprovação */
  role: string;
  pronoun: 'she' | 'he' | 'they';
  /** instrutor e kit criados na biblioteca ao terminar (`library_templates.key`) */
  presenterKey: string;
  kitKey: string;
  /** foto enviada ao HeyGen (as outras ficam só na plataforma) */
  photoAssetId: string;
  heygen: { groupId?: string; base?: PresenterCaptureLook; cameras: PresenterCaptureLook[]; baseAttempt?: number };
  elevenlabs?: { voiceId: string; voiceName: string; requiresVerification?: boolean };
  /** o instrutor e o kit já estão na biblioteca */
  published?: boolean;
  /**
   * Retratos do avatar guardados na plataforma ao terminar (assets de imagem comuns, sem `metadata.presenterCapture`:
   * aparecem nos vídeos e nas telas da equipe). Saem junto com a geração ou a captura (`clearGeneration`, `deleteCapture`).
   */
  portraitAssetIds?: string[];
  /** produção do visual da geração (ausente = gerada sem a etapa) */
  styling?: PresenterCaptureStyling;
  /** troca do visual de um apresentador pronto: as câmeras atuais e o kit seguem valendo até as 3 novas ficarem prontas */
  restyle?: PresenterCaptureStyling & { cameras: PresenterCaptureLook[]; error?: string };
  /** aprovações de visual pela pessoa, da mais antiga para a mais recente (a última escolhida é a em uso) */
  stylingApprovals?: PresenterStylingApproval[];
  error?: string;
  notes: string[];
}

/** Há personagem ou voz desta captura num fornecedor de verdade (simulação não conta). */
export function captureHasProviderArtifacts(g: PresenterCaptureGeneration | null | undefined): boolean {
  if (!g || g.simulated) return false;
  return !!(g.heygen?.groupId || g.heygen?.base || g.heygen?.cameras?.length || g.elevenlabs?.voiceId);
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
    /** primeira gravação de voz (as demais, quando há, estão em `voiceTakes`) */
    voiceAssetId: text('voice_asset_id').notNull().references(() => assets.id),
    /** duração somada de todas as gravações, medida no servidor */
    voiceDurationSeconds: real('voice_duration_seconds').notNull(),
    /** todas as gravações de voz, na ordem; null nas capturas de antes das três gravações (uma só, em `voiceAssetId`) */
    voiceTakes: jsonb('voice_takes').$type<PresenterCaptureVoiceTake[]>(),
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
