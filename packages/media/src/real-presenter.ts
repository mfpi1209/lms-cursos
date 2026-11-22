import { createHash } from 'node:crypto';
import type { AvatarPhoto, CharacterLookGenerator, LookGenerator, PhotoAvatarGenerator, ReferenceImage } from './heygen-looks';
import { advanceInstructor, instructorSlug, type InstructorPronoun, type InstructorState } from './new-instructor';

/**
 * Apresentador REAL: avatar a partir da foto de uma pessoa que autorizou (HeyGen) + 3 câmeras dentro de um estúdio
 * com zonas + voz clonada da amostra dela (ElevenLabs). Mesma máquina de passos do instrutor fictício
 * (`advanceInstructor`), trocando "personagem por texto" por "personagem pela foto" e somando o passo da voz.
 *
 * Cada `advanceRealPresenter` dá UM passo e devolve o estado novo; quem chama grava antes de chamar de novo.
 * Retomar nunca paga de novo: os visuais usam Idempotency-Key estável (captura + foto + tentativa) e a voz é
 * procurada pelo nome antes de clonar (a clonagem não tem chave de idempotência).
 *
 * PAGO: 4 visuais no HeyGen (créditos de API) e uma vaga de voz no ElevenLabs. Rosto e voz de pessoa real: só chame
 * com a autorização registrada e com a aprovação de quem paga. Nada aqui confere isso; quem chama confere.
 */

/** visuais gerados por apresentador real: avatar pela foto + esquerda + direita + 3/4 */
export const REAL_PRESENTER_LOOKS = 4;

export interface VoiceSample {
  bytes: Uint8Array;
  mime: string;
  filename: string;
}

export interface VoiceCloner {
  readonly simulated: boolean;
  findVoiceIdByName(name: string): Promise<string | null>;
  cloneVoice(input: { name: string; files: VoiceSample[]; description?: string; labels?: Record<string, string> }): Promise<{ voiceId: string; requiresVerification: boolean }>;
  /** voz que já não existe conta como apagada */
  deleteVoice(voiceId: string): Promise<void>;
}

/** Modo de demonstração: nada sai do servidor; o id é determinístico pelo nome. */
export class SimulatedVoiceCloner implements VoiceCloner {
  readonly simulated = true;
  static voiceIdFor(name: string): string {
    return `sim_voice_${createHash('sha256').update(name).digest('hex').slice(0, 12)}`;
  }
  async findVoiceIdByName(): Promise<string | null> {
    return null;
  }
  async cloneVoice(input: { name: string }): Promise<{ voiceId: string; requiresVerification: boolean }> {
    return { voiceId: SimulatedVoiceCloner.voiceIdFor(input.name), requiresVerification: false };
  }
  async deleteVoice(): Promise<void> {
    // simulação: não há nada no fornecedor
  }
}

export interface RealPresenterSpec {
  /** id da captura (entra nas chaves de idempotência e no nome da voz) */
  captureId: string;
  /** nome no letreiro */
  name: string;
  pronoun: InstructorPronoun;
  studioLabel: string;
  /** descrição do cenário em inglês (`studio.sceneryPrompt`) */
  sceneryPrompt: string;
}

export interface RealPresenterVoice {
  voiceId: string;
  voiceName: string;
  requiresVerification?: boolean;
}

export interface RealPresenterState extends InstructorState {
  /** personagem (grupo) no HeyGen: é o que se apaga quando a pessoa retira a autorização */
  groupId?: string;
  voice?: RealPresenterVoice;
  /** tentativas do avatar pela foto (entra na chave de idempotência: pedir de novo depois de uma falha é um pedido novo) */
  baseAttempt?: number;
}

export type RealPresenterStep = 'character' | 'cameras' | 'voice' | 'done' | 'failed';

export interface RealPresenterAdvance {
  state: RealPresenterState;
  changed: boolean;
  done: boolean;
  step: RealPresenterStep;
  error?: string;
  /** o que foi pedido a fornecedor NESTE passo */
  started: string[];
  notes: string[];
}

/** Nome da voz na conta do ElevenLabs: único por captura, para achar de novo sem clonar duas vezes. */
export function realPresenterVoiceName(spec: Pick<RealPresenterSpec, 'name' | 'captureId'>): string {
  return `${spec.name.trim().slice(0, 40)} · ${spec.captureId}`.slice(0, 100);
}

const BASE_LABEL = 'Avatar a partir da foto de uma pessoa real, com autorização registrada';

/**
 * Um passo. Ordem: avatar pela foto (criar → esperar) → 3 câmeras do estúdio (criar todas → esperar) → voz clonada.
 * A voz fica por último: se o HeyGen recusar a foto, nada da pessoa terá ido para o ElevenLabs.
 * `photo` e `voiceSamples` só são lidos quando o passo vai mesmo enviar os arquivos (as gravações vão todas no mesmo
 * pedido de clonagem).
 */
export async function advanceRealPresenter(
  input: {
    spec: RealPresenterSpec;
    state: RealPresenterState;
    workspaceId: string;
    /** sha256 da foto enviada ao HeyGen (chave de idempotência sem precisar abrir o arquivo) */
    photoSha256: string;
    photo: () => Promise<AvatarPhoto>;
    referenceImage: ReferenceImage;
    /** uma amostra por gravação de voz (1 a 3), todas enviadas juntas */
    voiceSamples: () => Promise<VoiceSample[]>;
    retryFailed?: boolean;
  },
  deps: { looks: LookGenerator & PhotoAvatarGenerator; voices: VoiceCloner },
): Promise<RealPresenterAdvance> {
  const { spec } = input;
  let groupId = input.state.groupId;
  let baseAttempt = input.state.baseAttempt ?? 0;
  if (input.retryFailed && input.state.base?.status === 'failed') baseAttempt += 1;

  // o gerador de personagem do instrutor fictício, com "criar por texto" trocado por "criar pela foto"
  const gen: CharacterLookGenerator = {
    simulated: deps.looks.simulated,
    generateLookFromPrompt: (i) => deps.looks.generateLookFromPrompt(i),
    getLookGeneration: async (id) => {
      const r = await deps.looks.getLookGeneration(id);
      if (r.groupId) groupId ??= r.groupId;
      return r;
    },
    createCharacterFromPrompt: async (i) => {
      const r = await deps.looks.createCharacterFromPhoto({ name: i.name ?? spec.name, photo: await input.photo(), idempotencyKey: i.idempotencyKey });
      if (r.groupId) groupId ??= r.groupId;
      return r;
    },
  };

  const r = await advanceInstructor(
    {
      spec: {
        name: spec.name,
        pronoun: spec.pronoun,
        // não é um prompt: só alimenta a chave de idempotência (captura + foto + tentativa)
        characterPrompt: `foto:${spec.captureId}:${input.photoSha256}:t${baseAttempt}`,
        studioLabel: spec.studioLabel,
        sceneryPrompt: spec.sceneryPrompt,
        baseLabel: BASE_LABEL,
        camPrefix: instructorSlug(spec.name) || 'real',
      },
      state: { ...(input.state.base ? { base: input.state.base } : {}), cameras: input.state.cameras },
      workspaceId: input.workspaceId,
      referenceImage: input.referenceImage,
      ...(input.retryFailed ? { retryFailed: true } : {}),
    },
    gen,
  );

  const state: RealPresenterState = { ...r.state, ...(groupId ? { groupId } : {}), ...(input.state.voice ? { voice: input.state.voice } : {}), ...(baseAttempt ? { baseAttempt } : {}) };
  let changed = r.changed || groupId !== input.state.groupId || baseAttempt !== (input.state.baseAttempt ?? 0);
  const notes = [...r.notes];
  const started = [...r.started];
  const out = (step: RealPresenterStep, error?: string): RealPresenterAdvance => ({ state, changed, done: step === 'done', step, ...(error ? { error } : {}), started, notes });

  if (r.step === 'failed') return out('failed', r.error);
  if (!r.done) return out(r.step === 'character' ? 'character' : 'cameras');
  if (state.voice) return out('done');
  // as câmeras ficaram prontas neste passo: grava primeiro, a voz vai no próximo
  if (r.changed) return out('voice');

  const voiceName = realPresenterVoiceName(spec);
  let voiceId = await deps.voices.findVoiceIdByName(voiceName);
  let requiresVerification = false;
  if (!voiceId) {
    const c = await deps.voices.cloneVoice({
      name: voiceName,
      files: await input.voiceSamples(),
      description: 'Voz clonada de pessoa real, com autorização registrada na plataforma.',
      labels: { language: 'pt' },
    });
    voiceId = c.voiceId;
    requiresVerification = c.requiresVerification;
    started.push(`voz:${voiceId}`);
  } else {
    notes.push('A voz já estava na conta do ElevenLabs (clonada numa tentativa anterior); nada foi clonado de novo.');
  }
  state.voice = { voiceId, voiceName, ...(requiresVerification ? { requiresVerification: true } : {}) };
  changed = true;
  if (requiresVerification) notes.push('O ElevenLabs pede a verificação desta voz na conta antes de ela poder narrar.');
  return out('done');
}
