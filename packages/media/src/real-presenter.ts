import { createHash } from 'node:crypto';
import type { AvatarPhoto, CharacterLookGenerator, LookGenerator, PhotoAvatarGenerator, ReferenceImage } from './heygen-looks';
import { advanceInstructor, instructorSlug, type AdvanceResult, type InstructorCamera, type InstructorPronoun, type InstructorState } from './new-instructor';
import { STYLING_MAX_OPTIONS, stylingIdempotencyKey } from './presenter-styling';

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
/** câmeras do estúdio geradas de novo quando o visual muda (esquerda + direita + 3/4) */
export const REAL_PRESENTER_CAMERAS = 3;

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

/**
 * Produção do visual (opcional). `choosing`: parado depois do avatar pela foto, esperando o autor pedir opções,
 * escolher uma ou seguir sem produção; `skipped`: seguiu sem produção; `chosen`: visual escolhido, de onde saem as
 * câmeras do estúdio. As opções são visuais novos da MESMA pessoa no MESMO personagem do HeyGen, sempre derivados do
 * avatar pela foto (nunca de outra opção, para não acumular desvio).
 */
export interface RealPresenterStyling {
  phase: 'choosing' | 'skipped' | 'chosen';
  /** rodada de opções (entra na chave de idempotência: pedir opções novas é um pedido novo) */
  round: number;
  /** opções da rodada atual (de 1 a 2) */
  looks: InstructorCamera[];
  /** o visual escolhido (cópia de uma das opções, pronta) */
  chosen?: InstructorCamera;
}

/** Troca do visual de um apresentador pronto: uma produção nova, com as câmeras novas guardadas à parte. */
export interface RealPresenterRestyle extends RealPresenterStyling {
  /** câmeras geradas do visual novo; só substituem as atuais quando as 3 ficarem prontas */
  cameras: InstructorCamera[];
}

export interface RealPresenterState extends InstructorState {
  /** personagem (grupo) no HeyGen: é o que se apaga quando a pessoa retira a autorização */
  groupId?: string;
  voice?: RealPresenterVoice;
  /** tentativas do avatar pela foto (entra na chave de idempotência: pedir de novo depois de uma falha é um pedido novo) */
  baseAttempt?: number;
  /** produção do visual da geração (ausente = sem a etapa, como antes) */
  styling?: RealPresenterStyling;
  /** troca do visual depois de pronto; as câmeras atuais seguem valendo até as novas ficarem prontas */
  restyle?: RealPresenterRestyle;
}

export type RealPresenterStep = 'character' | 'styling' | 'cameras' | 'voice' | 'done' | 'failed';

export interface RealPresenterAdvance {
  state: RealPresenterState;
  changed: boolean;
  done: boolean;
  step: RealPresenterStep;
  error?: string;
  /** o que foi pedido a fornecedor NESTE passo */
  started: string[];
  notes: string[];
  /** a troca de visual terminou NESTE passo: as câmeras novas passaram a valer (quem chama atualiza a biblioteca) */
  restyled?: boolean;
}

/** Nome da voz na conta do ElevenLabs: único por captura, para achar de novo sem clonar duas vezes. */
export function realPresenterVoiceName(spec: Pick<RealPresenterSpec, 'name' | 'captureId'>): string {
  return `${spec.name.trim().slice(0, 40)} · ${spec.captureId}`.slice(0, 100);
}

const BASE_LABEL = 'Avatar a partir da foto de uma pessoa real, com autorização registrada';

/** consulta um visual gerando; devolve pronto/falha (mesma regra das câmeras do instrutor) */
async function pollLook(looks: LookGenerator, cam: InstructorCamera, onGroup: (g: string) => void): Promise<{ cam: InstructorCamera; changed: boolean }> {
  if (cam.status !== 'generating' || !cam.generationId) return { cam, changed: false };
  const r = await looks.getLookGeneration(cam.generationId);
  if (r.groupId) onGroup(r.groupId);
  if (r.status === 'completed') return { cam: { ...cam, status: 'ready', lookId: r.lookId ?? cam.generationId, ...(r.previewUrl ? { previewUrl: r.previewUrl } : {}) }, changed: true };
  if (r.status === 'failed') return { cam: { ...cam, status: 'failed', generationError: (r.error ?? 'falha na geração').slice(0, 500) }, changed: true };
  return { cam, changed: false };
}

/**
 * Um passo. Ordem: avatar pela foto (criar → esperar) → [produção do visual, se pedida] → 3 câmeras do estúdio (criar
 * todas → esperar) → voz clonada. A voz fica por último: se o HeyGen recusar a foto, nada da pessoa terá ido para o
 * ElevenLabs. `photo` e `voiceSamples` só são lidos quando o passo vai mesmo enviar os arquivos (as gravações vão todas
 * no mesmo pedido de clonagem).
 *
 * Produção do visual (`state.styling.phase === 'choosing'`): o passo para depois do avatar pela foto e só consulta as
 * opções pedidas (`requestRealPresenterStyling`); quem anda é o autor, escolhendo (`chooseRealPresenterStyling`) ou
 * seguindo sem (`skipRealPresenterStyling`). Uma opção que falha não para nada: as outras continuam escolhíveis. Com o
 * visual escolhido, as câmeras saem dele em vez do avatar pela foto.
 *
 * Troca de visual (`state.restyle`, apresentador pronto): mesma coisa, com as câmeras novas à parte; quando as 3 ficam
 * prontas, elas passam a valer (`restyled: true`). A voz não muda.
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
  const onGroup = (g: string) => { groupId ??= g; };

  // o gerador de personagem do instrutor fictício, com "criar por texto" trocado por "criar pela foto"
  const gen: CharacterLookGenerator = {
    simulated: deps.looks.simulated,
    generateLookFromPrompt: (i) => deps.looks.generateLookFromPrompt(i),
    getLookGeneration: async (id) => {
      const r = await deps.looks.getLookGeneration(id);
      if (r.groupId) onGroup(r.groupId);
      return r;
    },
    createCharacterFromPrompt: async (i) => {
      const r = await deps.looks.createCharacterFromPhoto({ name: i.name ?? spec.name, photo: await input.photo(), idempotencyKey: i.idempotencyKey });
      if (r.groupId) onGroup(r.groupId);
      return r;
    },
  };

  const instructorSpec = {
    name: spec.name,
    pronoun: spec.pronoun,
    // não é um prompt: só alimenta a chave de idempotência (captura + foto + tentativa)
    characterPrompt: `foto:${spec.captureId}:${input.photoSha256}:t${baseAttempt}`,
    studioLabel: spec.studioLabel,
    sceneryPrompt: spec.sceneryPrompt,
    baseLabel: BASE_LABEL,
    camPrefix: instructorSlug(spec.name) || 'real',
  };
  const runInstructor = (state: InstructorState): Promise<AdvanceResult> =>
    advanceInstructor({ spec: instructorSpec, state, workspaceId: input.workspaceId, referenceImage: input.referenceImage, ...(input.retryFailed ? { retryFailed: true } : {}) }, gen);

  const state: RealPresenterState = structuredClone(input.state);
  let changed = false;
  const notes: string[] = [];
  const started: string[] = [];
  let restyled = false;
  const out = (step: RealPresenterStep, error?: string): RealPresenterAdvance => {
    if (groupId) state.groupId = groupId;
    if (baseAttempt) state.baseAttempt = baseAttempt;
    if (groupId !== input.state.groupId || baseAttempt !== (input.state.baseAttempt ?? 0)) changed = true;
    return { state, changed, done: step === 'done', step, ...(error ? { error } : {}), started, notes, ...(restyled ? { restyled: true } : {}) };
  };
  const absorb = (r: AdvanceResult) => {
    changed ||= r.changed;
    notes.push(...r.notes);
    started.push(...r.started);
  };
  /** consulta as opções de visual gerando; opção que falha fica marcada e vira nota, sem parar o fluxo */
  const pollOptions = async (st: RealPresenterStyling) => {
    for (let i = 0; i < st.looks.length; i++) {
      const p = await pollLook(deps.looks, st.looks[i]!, onGroup);
      if (!p.changed) continue;
      changed = true;
      st.looks[i] = p.cam;
      if (p.cam.status === 'failed') notes.push(`${p.cam.name}: o HeyGen não gerou esta opção (${p.cam.generationError ?? 'falha'}). As outras continuam valendo; dá para pedir opções novas.`);
    }
  };

  // A. troca de visual de um apresentador pronto
  if (state.restyle) {
    const rs = state.restyle;
    await pollOptions(rs);
    if (rs.phase !== 'chosen' || !rs.chosen) return out('styling');
    const r = await runInstructor({ base: rs.chosen, cameras: rs.cameras });
    absorb(r);
    rs.cameras = r.state.cameras;
    if (r.step === 'failed') return out('failed', r.error);
    if (!r.done) return out('cameras');
    // as 3 câmeras novas ficaram prontas: passam a valer; a produção vira a do apresentador
    state.cameras = rs.cameras;
    state.styling = { phase: 'chosen', round: rs.round, looks: rs.looks, chosen: rs.chosen };
    delete state.restyle;
    changed = true;
    restyled = true;
    return out('done');
  }

  // B. parado na produção do visual: avatar pela foto e, pronto ele, só as opções pedidas
  if (state.styling?.phase === 'choosing') {
    const base = state.base;
    if (!base || (input.retryFailed && base.status === 'failed')) {
      // sem câmeras no estado: o passo do instrutor só cria o avatar e volta
      const r = await runInstructor({ ...(base ? { base } : {}), cameras: [] });
      absorb(r);
      if (r.state.base) state.base = r.state.base;
      else delete state.base;
      return out(r.step === 'failed' ? 'failed' : 'character', r.error);
    }
    if (base.status === 'generating') {
      const p = await pollLook(gen, base, onGroup);
      if (p.changed) { changed = true; state.base = p.cam; }
      if (state.base!.status === 'failed') return out('failed', `Personagem: ${state.base!.generationError ?? 'falha'}`);
      return out(state.base!.status === 'ready' ? 'styling' : 'character');
    }
    if (base.status === 'failed') return out('failed', `Personagem: ${base.generationError ?? 'falha'}`);
    await pollOptions(state.styling);
    return out('styling');
  }

  // C. caminho de sempre; com visual escolhido, as câmeras saem dele (o avatar pela foto fica guardado como base)
  const chosen = state.styling?.phase === 'chosen' ? state.styling.chosen : undefined;
  const r = await runInstructor({ ...(chosen ? { base: chosen } : state.base ? { base: state.base } : {}), cameras: state.cameras });
  absorb(r);
  if (!chosen) {
    if (r.state.base) state.base = r.state.base;
    else delete state.base;
  }
  state.cameras = r.state.cameras;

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

/** O apresentador está pronto (avatar, 3 câmeras e voz): só então o visual pode ser trocado. */
export function realPresenterIsDone(state: RealPresenterState): boolean {
  return state.base?.status === 'ready' && state.cameras.length === REAL_PRESENTER_CAMERAS && state.cameras.every((c) => c.status === 'ready') && !!state.voice;
}

/**
 * Pede de 1 a 2 opções de visual (PAGO: uma imagem cada). Na geração (`restyle` ausente) só enquanto o fluxo está parado
 * na produção; num apresentador pronto (`restyle: true`) abre ou continua a troca de visual, que só aceita pedido antes
 * de um visual ser escolhido. As opções saem sempre do avatar pela foto. Quem chama grava o estado devolvido antes de
 * qualquer outro passo; uma queda no meio não paga de novo ao repetir (mesma rodada, mesmas chaves).
 */
export async function requestRealPresenterStyling(
  input: { spec: Pick<RealPresenterSpec, 'name'>; state: RealPresenterState; workspaceId: string; prompt: string; count: number; restyle?: boolean },
  looks: LookGenerator,
): Promise<{ state: RealPresenterState; started: string[]; round: number }> {
  const { state: s0 } = input;
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > STYLING_MAX_OPTIONS) throw new Error(`Peça de 1 a ${STYLING_MAX_OPTIONS} opções de visual.`);
  if (!input.prompt.trim()) throw new Error('Pedido de visual vazio.');
  const base = s0.base;
  if (base?.status !== 'ready') throw new Error('O avatar pela foto ainda não está pronto.');
  let target: RealPresenterStyling;
  if (input.restyle) {
    if (!realPresenterIsDone(s0)) throw new Error('O visual só pode ser trocado com o apresentador pronto.');
    if (s0.restyle?.phase === 'chosen') throw new Error('As câmeras do visual escolhido já estão sendo geradas.');
    target = s0.restyle ?? { phase: 'choosing', round: 0, looks: [] };
  } else {
    if (s0.styling?.phase !== 'choosing') throw new Error('A produção do visual não está aberta nesta geração.');
    target = s0.styling;
  }
  if (target.looks.some((l) => l.status === 'generating')) throw new Error('Espere as opções em andamento antes de pedir outras.');
  const round = Math.max(s0.styling?.round ?? 0, s0.restyle?.round ?? 0) + 1;
  const created: InstructorCamera[] = [];
  const started: string[] = [];
  for (let i = 1; i <= input.count; i++) {
    const name = `${input.spec.name.trim().slice(0, 30)} · visual ${round}.${i}`.slice(0, 60);
    const idempotencyKey = stylingIdempotencyKey(input.workspaceId, base.lookId, input.prompt, round, i);
    const { generationId } = await looks.generateLookFromPrompt({ sourceLookId: base.lookId, prompt: input.prompt, aspectRatio: '16:9', idempotencyKey, name });
    created.push({ id: `visual_r${round}_${i}`, name, lookId: generationId, generationId, status: 'generating', nativeFraming: 'medium', angle: 'front', placement: 'center', sourceLookId: base.lookId, generationPrompt: `Produção do visual, rodada ${round}, opção ${i}` });
    started.push(generationId);
  }
  const next = structuredClone(s0);
  const updated: RealPresenterStyling = { phase: 'choosing', round, looks: created };
  if (input.restyle) next.restyle = { ...updated, cameras: [] };
  else next.styling = updated;
  return { state: next, started, round };
}

/** Escolhe uma opção pronta (puro). A aprovação da pessoa é conferida e gravada por quem chama. */
export function chooseRealPresenterStyling(state: RealPresenterState, lookId: string, opts: { restyle?: boolean } = {}): RealPresenterState {
  const target = opts.restyle ? state.restyle : state.styling;
  if (!target || target.phase !== 'choosing') throw new Error(opts.restyle ? 'Não há troca de visual aberta.' : 'A produção do visual não está aberta nesta geração.');
  const look = target.looks.find((l) => l.id === lookId || l.lookId === lookId);
  if (!look) throw new Error('Opção de visual não encontrada.');
  if (look.status !== 'ready') throw new Error('Esta opção de visual não está pronta.');
  const next = structuredClone(state);
  const chosen = { ...structuredClone(look) };
  if (opts.restyle) next.restyle = { ...next.restyle!, phase: 'chosen', chosen, cameras: [] };
  else next.styling = { ...next.styling!, phase: 'chosen', chosen };
  return next;
}

/**
 * Segue sem produção (geração) ou desiste da troca (apresentador pronto, antes de escolher). As opções já geradas ficam
 * no personagem do HeyGen e saem com ele na exclusão.
 */
export function skipRealPresenterStyling(state: RealPresenterState, opts: { restyle?: boolean } = {}): RealPresenterState {
  const next = structuredClone(state);
  if (opts.restyle) {
    if (!next.restyle) return next;
    if (next.restyle.phase === 'chosen') throw new Error('As câmeras do visual escolhido já estão sendo geradas.');
    delete next.restyle;
    return next;
  }
  if (next.styling?.phase !== 'choosing') throw new Error('A produção do visual não está aberta nesta geração.');
  next.styling = { ...next.styling, phase: 'skipped' };
  return next;
}
