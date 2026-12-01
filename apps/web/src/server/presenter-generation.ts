import { DomainError, library, media as mediaRepo, presenterCaptures, schema, type Database } from '@lms/db';
import { externalHostOf, type Camera, type PresenterTemplateData, type TemplateDataByKind } from '@lms/course-schema';
import {
  advanceRealPresenter,
  buildStylingPrompt,
  chooseRealPresenterStyling,
  instructorCameraSpecs,
  instructorSlug,
  MAX_REFERENCE_BASE64_BYTES,
  normalizeStylingOptions,
  REAL_PRESENTER_CAMERAS,
  REAL_PRESENTER_LOOKS,
  requestRealPresenterStyling,
  skipRealPresenterStyling,
  STYLING_BEARD,
  STYLING_COLOR_SWATCH,
  STYLING_COLORS,
  STYLING_HAIR,
  STYLING_LABELS,
  STYLING_LIGHTING,
  STYLING_MAKEUP,
  STYLING_MAX_OPTIONS,
  STYLING_NOTE_MAX,
  STYLING_OUTFIT_GROUPS,
  STYLING_SKIN,
  studioLabelOf,
  stylingAuditData,
  stylingIsNoop,
  stylingSummary,
  type AvatarPhoto,
  type InstructorCamera,
  type LookGenerator,
  type PhotoAvatarGenerator,
  type PresenterStylingOptions,
  type RealPresenterState,
  type ReferenceImage,
  type StorageAdapter,
  type VoiceCloner,
  type VoiceSample,
} from '@lms/media';
import { PROVIDER_SHARING_TERM_VERSIONS, STYLING_TERM_VERSIONS } from '@/lib/legal/presenter-consent';
import type { MediaConverter } from './media-probe';
import { baseKitFor, studioOf, usdPerCredit } from './new-instructor';
import { localizeCameraPortraits, type SavePortrait } from './presenter-portraits';

/**
 * Apresentador REAL, passo "gerar": avatar pela foto (HeyGen) + 3 câmeras num estúdio com zonas + voz clonada da
 * amostra (ElevenLabs) → instrutor + kit na biblioteca. Mesmo desenho do "Novo instrutor": orçamento sem chamar
 * fornecedor, aprovação explícita da ação paga, estado gravado a cada passo (na própria captura, `generation`),
 * modo de demonstração. Retomar nunca paga de novo.
 *
 * Três travas valem aqui, qualquer que seja a rota que chame:
 *  1. autorização: a captura só existe com o termo aceito, e a versão aceita precisa ser uma das que autorizam o
 *     envio a fornecedor (`PROVIDER_SHARING_TERM_VERSIONS`);
 *  2. gasto: nada é pedido sem `startGeneration` (a aprovação), que confere o teto de 24 h no modo real;
 *  3. exclusão: `deleteAtProviders` apaga o personagem e a voz lá fora antes de qualquer coisa ser apagada aqui.
 *
 * O retrato do avatar (a imagem gerada da pessoa) é trazido para a plataforma ao terminar, numa pasta da própria captura
 * e registrado em `generation.portraitAssetIds`: sai junto quando a geração ou a captura é apagada.
 *
 * Produção do visual (opcional, o "modo vaidade"): pedida na aprovação, o fluxo para depois do avatar pela foto; o
 * autor pede de 1 a 2 opções (roupa, cabelo, barba, maquiagem, luz e retoque, em listas fechadas), vê antes e depois e
 * escolhe uma, com a marcação de que a pessoa viu e aprovou; ou segue sem. As câmeras saem do visual escolhido. Num
 * apresentador pronto, "Mudar o visual" faz o mesmo numa troca à parte (`generation.restyle`): as câmeras novas e o
 * kit só passam a valer quando as 3 ficam prontas; a voz não muda. Cada opção é uma imagem paga, com orçamento,
 * aprovação explícita e o mesmo freio de taxa; os retratos das opções vêm para a pasta da captura como os outros.
 */

type Generation = schema.PresenterCaptureGeneration;
type Pronoun = Generation['pronoun'];

export interface GenerationInput {
  role: string;
  pronoun: Pronoun;
  studioKey: string;
  /** parar depois do avatar pela foto para a produção do visual */
  styling?: boolean;
}

export interface GenerationProviders {
  simulated: boolean;
  looks: LookGenerator & PhotoAvatarGenerator;
  voices: VoiceCloner;
}

export interface GenerationDeps extends GenerationProviders {
  db: Database;
  /** bytes de um arquivo da captura no storage */
  readAsset: (asset: { storageProvider: string; storageKey: string }) => Promise<Uint8Array>;
  converter: MediaConverter;
  /** imagem do estúdio (referência das câmeras) */
  referenceImageFor: (assetId: string) => Promise<ReferenceImage>;
  /** freio de taxa, chamado antes de qualquer passo que peça algo novo a fornecedor */
  wouldSpend: (phase: string) => void;
  /** teto de 24 h do workspace para um acréscimo em USD (modo real) */
  budgetCheck: (addUsd: number) => Promise<mediaRepo.BudgetCheck>;
  /** guarda o retrato na plataforma (`presenter-portraits.ts`); nunca lança */
  savePortrait: SavePortrait;
}

function fail(code: 'VALIDATION' | 'CONFLICT' | 'NOT_FOUND', message: string): never {
  throw new DomainError(code, message);
}

/** A autorização registrada cobre o envio a fornecedor? (trava 1) */
export function assertConsentCoversProviders(capture: Pick<presenterCaptures.CaptureView, 'consentTermVersion' | 'consentName' | 'consentAt'>): void {
  if (!capture.consentName || !capture.consentAt) fail('CONFLICT', 'Este apresentador não tem autorização registrada. Nada foi enviado.');
  if (!PROVIDER_SHARING_TERM_VERSIONS.includes(capture.consentTermVersion)) {
    fail('CONFLICT', `A autorização registrada (termo ${capture.consentTermVersion}) não cobre o envio das fotos e da voz a fornecedores. Peça um novo aceite com o termo atual. Nada foi enviado.`);
  }
}

/**
 * A autorização registrada permite a produção do visual? Além do envio a fornecedor, a versão precisa estar em
 * `STYLING_TERM_VERSIONS` (inclui a anterior, sem o parágrafo do ajuste de visual, porque cada visual é aprovado pela
 * pessoa e essa aprovação é registrada; a confirmar com o jurídico).
 */
export function assertConsentCoversStyling(capture: Pick<presenterCaptures.CaptureView, 'consentTermVersion' | 'consentName' | 'consentAt'>): void {
  assertConsentCoversProviders(capture);
  if (!STYLING_TERM_VERSIONS.includes(capture.consentTermVersion)) fail('CONFLICT', `A autorização registrada (termo ${capture.consentTermVersion}) não cobre o ajuste do visual. Peça um novo aceite com o termo atual.`);
}

/** Chaves do instrutor e do kit na biblioteca: levam o fim do id da captura, então nunca colidem com um instrutor fictício. */
export function generationKeys(name: string, captureId: string, studioKey: string) {
  const slug = instructorSlug(name) || 'pessoa';
  const sfx = captureId.replace(/[^0-9a-z]/g, '').slice(-4) || 'real';
  const label = studioLabelOf(studioKey);
  const tail = `real-${slug.slice(0, 24)}-${sfx}`;
  return { presenterKey: tail, kitKey: `${/^\d+$/.test(label) ? `estudio${label}` : studioKey.slice(0, 24)}-${tail}`.slice(0, 60), studioLabel: label };
}

/** Foto que vai ao HeyGen: a de frente; sem ela, a de três quartos; senão a primeira. As outras ficam só aqui. */
export function pickAvatarPhoto<T extends { pose: schema.PresenterCapturePose }>(photos: T[]): T {
  const p = photos.find((x) => x.pose === 'front') ?? photos.find((x) => x.pose === 'three_quarter') ?? photos[0];
  if (!p) fail('CONFLICT', 'Este apresentador não tem fotos.');
  return p;
}

/** Produção do visual, como a tela mostra (opções, antes e depois, o que foi escolhido). */
export interface StylingView {
  /** `initial` = etapa da geração; `restyle` = troca de visual de um apresentador pronto */
  mode: 'initial' | 'restyle';
  phase: 'choosing' | 'skipped' | 'chosen';
  round: number;
  /** "antes": o visual em uso (câmera 3/4 pronta) ou, na geração, o avatar pela foto */
  beforeUrl?: string;
  request?: { options: schema.PresenterStylingChoice; summary: string; count: number };
  looks: Array<{ id: string; name: string; status: string; previewUrl?: string; error?: string }>;
  chosenId?: string;
  /** troca de visual: as câmeras novas */
  cameras?: Array<{ id: string; name: string; zone?: string; status: string; previewUrl?: string }>;
  error?: string;
  /** algo está gerando: a tela continua consultando */
  busy: boolean;
  /** última aprovação de visual pela pessoa */
  approvedAt?: string;
}

export interface GenerationStatus {
  captureId: string;
  name: string;
  status: schema.PresenterCaptureStatus;
  step: 'idle' | 'character' | 'styling' | 'cameras' | 'voice' | 'done' | 'failed';
  simulated: boolean;
  presenterKey?: string;
  kitKey?: string;
  error?: string;
  notes: string[];
  base?: { status: string; previewUrl?: string };
  cameras: Array<{ id: string; name: string; zone?: string; status: string; previewUrl?: string }>;
  voice: { status: 'waiting' | 'ready'; requiresVerification?: boolean };
  styling?: StylingView;
}

function stylingView(g: Generation, name: string): StylingView | undefined {
  const st = g.restyle ?? g.styling;
  if (!st) return undefined;
  const restyle = !!g.restyle;
  const center = g.heygen.cameras.find((c) => c.zone === 'center' && c.status === 'ready');
  const beforeUrl = (restyle ? center?.previewUrl : undefined) ?? g.heygen.base?.previewUrl ?? center?.previewUrl;
  const specs = instructorCameraSpecs({ name, studioLabel: studioLabelOf(g.studioKey), camPrefix: instructorSlug(name) || 'real' });
  const newCams = g.restyle?.cameras ?? [];
  const camsBusy = !!g.restyle && g.restyle.phase === 'chosen' && !g.restyle.error && !(newCams.length === REAL_PRESENTER_CAMERAS && newCams.every((c) => c.status === 'ready'));
  const lastApproval = g.stylingApprovals?.at(-1);
  return {
    mode: restyle ? 'restyle' : 'initial',
    phase: st.phase,
    round: st.round,
    ...(beforeUrl ? { beforeUrl } : {}),
    ...(st.request ? { request: { options: st.request.options, summary: stylingSummary(st.request.options as PresenterStylingOptions), count: st.request.count } } : {}),
    looks: st.looks.map((l) => ({ id: l.id, name: l.name, status: l.status, ...(l.previewUrl ? { previewUrl: l.previewUrl } : {}), ...(l.generationError ? { error: l.generationError } : {}) })),
    ...(st.chosen ? { chosenId: st.chosen.id } : {}),
    ...(g.restyle
      ? {
          cameras: specs.map((sp) => {
            const cam = newCams.find((x) => x.id === sp.id);
            return { id: sp.id, name: sp.name, zone: sp.zone, status: cam?.status ?? 'waiting', ...(cam?.previewUrl ? { previewUrl: cam.previewUrl } : {}) };
          }),
        }
      : {}),
    ...(g.restyle?.error ? { error: g.restyle.error } : {}),
    busy: st.looks.some((l) => l.status === 'generating') || camsBusy,
    ...(lastApproval ? { approvedAt: lastApproval.confirmedAt } : {}),
  };
}

export function generationStatus(capture: Pick<presenterCaptures.CaptureView, 'id' | 'name' | 'status' | 'generation'>): GenerationStatus {
  const g = capture.generation;
  if (!g) return { captureId: capture.id, name: capture.name, status: capture.status, step: 'idle', simulated: false, notes: [], cameras: [], voice: { status: 'waiting' } };
  const specs = instructorCameraSpecs({ name: capture.name, studioLabel: studioLabelOf(g.studioKey), camPrefix: instructorSlug(capture.name) || 'real' });
  const cams = g.heygen.cameras;
  const camsReady = cams.length === 3 && cams.every((c) => c.status === 'ready');
  const step: GenerationStatus['step'] =
    capture.status === 'failed'
      ? 'failed'
      : capture.status === 'ready'
        ? 'done'
        : g.heygen.base?.status !== 'ready'
          ? 'character'
          : g.styling?.phase === 'choosing'
            ? 'styling'
            : !camsReady
              ? 'cameras'
              : 'voice';
  const styling = stylingView(g, capture.name);
  return {
    captureId: capture.id,
    name: capture.name,
    status: capture.status,
    step,
    simulated: g.simulated,
    presenterKey: g.presenterKey,
    kitKey: g.kitKey,
    ...(g.error ? { error: g.error } : {}),
    notes: g.notes,
    ...(g.heygen.base ? { base: { status: g.heygen.base.status, ...(g.heygen.base.previewUrl ? { previewUrl: g.heygen.base.previewUrl } : {}) } } : {}),
    cameras: specs.map((sp) => {
      const cam = cams.find((x) => x.id === sp.id);
      return { id: sp.id, name: sp.name, zone: sp.zone, status: cam?.status ?? 'waiting', ...(cam?.previewUrl ? { previewUrl: cam.previewUrl } : {}) };
    }),
    voice: g.elevenlabs?.voiceId ? { status: 'ready', ...(g.elevenlabs.requiresVerification ? { requiresVerification: true } : {}) } : { status: 'waiting' },
    ...(styling ? { styling } : {}),
  };
}

async function loaded(db: Database, workspaceId: string, captureId: string) {
  const r = await presenterCaptures.getCaptureWithAssets(db, workspaceId, captureId);
  if (!r) fail('NOT_FOUND', 'Apresentador não encontrado');
  return r;
}

/**
 * Orçamento (não chama fornecedor nem abre arquivo): o que será enviado, o que será criado, as chaves e o custo
 * estimado, com a situação do teto de 24 h no modo real.
 */
export async function quoteGeneration(deps: Pick<GenerationDeps, 'db' | 'simulated' | 'budgetCheck'>, workspaceId: string, captureId: string, input: GenerationInput) {
  const { capture, photos, voices } = await loaded(deps.db, workspaceId, captureId);
  assertConsentCoversProviders(capture);
  const resume = capture.generation ? generationStatus(capture) : null;
  const studioKey = capture.generation?.studioKey ?? input.studioKey;
  const studio = await studioOf(deps.db, workspaceId, studioKey);
  const keys = generationKeys(capture.name, capture.id, studioKey);
  const photo = pickAvatarPhoto(photos);
  const base = await baseKitFor(deps.db, workspaceId, studioKey, keys.kitKey);
  const credits = REAL_PRESENTER_LOOKS;
  const usd = deps.simulated ? 0 : Math.round(credits * usdPerCredit() * 100) / 100;
  const budget = deps.simulated || resume ? null : await deps.budgetCheck(usd);
  return {
    simulated: deps.simulated,
    captureId: capture.id,
    name: capture.name,
    presenterKey: capture.generation?.presenterKey ?? keys.presenterKey,
    kitKey: capture.generation?.kitKey ?? keys.kitKey,
    studio: studio.row.name,
    cameras: instructorCameraSpecs({ name: capture.name, studioLabel: keys.studioLabel, camPrefix: instructorSlug(capture.name) || 'real' }).map((c) => ({ id: c.id, name: c.name, zone: c.zone })),
    looks: REAL_PRESENTER_LOOKS,
    /** o que sai da plataforma: UMA foto e as gravações de voz (todas, num pedido só; `voiceSeconds` é a soma) */
    sends: { photoPose: photo.pose, photoUrl: `/api/assets/${photo.id}`, photosKept: photos.length - 1, voiceSeconds: capture.voiceDurationSeconds, voiceTakes: voices.length },
    consent: { name: capture.consentName, at: capture.consentAt, termVersion: capture.consentTermVersion, mode: capture.consentMode },
    estimate: {
      heygenCredits: credits,
      usd,
      note: deps.simulated
        ? 'Modo de demonstração: nada sai do servidor e nada será cobrado.'
        : `${REAL_PRESENTER_LOOKS} visuais no HeyGen (avatar pela foto + 3 câmeras), cobrados em créditos de API (≈ 1 crédito cada; o valor exato não é documentado). A clonagem no ElevenLabs não tem preço por voz documentado: ocupa uma vaga de voz da conta e depende do plano.`,
      /** produção do visual, se pedida: orçada à parte, por opção */
      stylingPerOption: { heygenCredits: 1, usd: deps.simulated ? 0 : Math.round(usdPerCredit() * 100) / 100 },
    },
    budget: budget ? { limitUsd: budget.limitUsd, spentUsd: budget.spentUsd, remainingUsd: budget.remainingUsd, exceeded: budget.exceeded } : null,
    copiesFrom: base ? { key: base.row.key, name: base.row.name } : null,
    resume,
  };
}

/**
 * A aprovação da ação paga (trava 2): grava a geração na captura, com quem aprovou e quando. Não chama fornecedor.
 * Captura que já tem geração só continua (nada novo é aprovado nem cobrado).
 */
export async function startGeneration(deps: Pick<GenerationDeps, 'db' | 'simulated' | 'budgetCheck'>, actor: { workspaceId: string; userId: string }, captureId: string, input: GenerationInput): Promise<void> {
  const q = await quoteGeneration(deps, actor.workspaceId, captureId, input);
  if (q.resume) return;
  const role = input.role.trim();
  if (!role) fail('VALIDATION', 'Diga o papel que aparece no letreiro.');
  if (!deps.simulated) mediaRepo.assertWithinBudget(await deps.budgetCheck(q.estimate.usd));
  const { capture, photos } = await loaded(deps.db, actor.workspaceId, captureId);
  const generation: Generation = {
    approvedBy: actor.userId,
    approvedAt: new Date().toISOString(),
    simulated: deps.simulated,
    studioKey: input.studioKey,
    role: role.slice(0, 60),
    pronoun: input.pronoun,
    presenterKey: q.presenterKey,
    kitKey: q.kitKey,
    photoAssetId: pickAvatarPhoto(photos).id,
    heygen: { cameras: [] },
    ...(input.styling ? { styling: { phase: 'choosing' as const, round: 0, looks: [] } } : {}),
    notes: [],
  };
  await presenterCaptures.saveGeneration(deps.db, {
    workspaceId: actor.workspaceId,
    captureId,
    status: 'generating',
    generation,
    expectedStatus: 'awaiting_generation',
    audit: { actorId: actor.userId, action: 'presenter_capture.generate', data: { simulado: deps.simulated, visuais: REAL_PRESENTER_LOOKS, voz: true, estudio: input.studioKey, estimativaUsd: q.estimate.usd, termo: capture.consentTermVersion, producaoVisual: !!input.styling } },
  });
}

const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])].map((n) => n.slice(0, 300)).slice(-10);

/** Estado da máquina de passos a partir do que está gravado na captura. */
function stateOf(g: Generation): RealPresenterState {
  const st = (x: schema.PresenterCaptureStyling) => ({ phase: x.phase, round: x.round, looks: x.looks as InstructorCamera[], ...(x.chosen ? { chosen: x.chosen as InstructorCamera } : {}) });
  return {
    ...(g.heygen.base ? { base: g.heygen.base } : {}),
    cameras: g.heygen.cameras,
    ...(g.heygen.groupId ? { groupId: g.heygen.groupId } : {}),
    ...(g.elevenlabs ? { voice: g.elevenlabs } : {}),
    ...(g.heygen.baseAttempt ? { baseAttempt: g.heygen.baseAttempt } : {}),
    ...(g.styling ? { styling: st(g.styling) } : {}),
    ...(g.restyle ? { restyle: { ...st(g.restyle), cameras: g.restyle.cameras as InstructorCamera[] } } : {}),
  };
}

/** Grava o estado da máquina na geração, mantendo o que só o servidor sabe (pedido, aprovações, erro da troca). */
function withState(g: Generation, s: RealPresenterState, opts: { restyled?: boolean } = {}): Generation {
  const next: Generation = {
    ...g,
    heygen: { ...(s.groupId ? { groupId: s.groupId } : {}), ...(s.base ? { base: s.base } : {}), cameras: s.cameras, ...(s.baseAttempt ? { baseAttempt: s.baseAttempt } : {}) },
    ...(s.voice ? { elevenlabs: s.voice } : {}),
  };
  if (s.styling) {
    // troca terminada: o pedido dela vira o da produção em uso
    const request = opts.restyled ? g.restyle?.request : (g.styling?.request ?? undefined);
    next.styling = { phase: s.styling.phase, round: s.styling.round, looks: s.styling.looks, ...(s.styling.chosen ? { chosen: s.styling.chosen } : {}), ...(request ? { request } : {}) };
  } else delete next.styling;
  if (s.restyle) {
    next.restyle = { phase: s.restyle.phase, round: s.restyle.round, looks: s.restyle.looks, cameras: s.restyle.cameras, ...(s.restyle.chosen ? { chosen: s.restyle.chosen } : {}), ...(g.restyle?.request ? { request: g.restyle.request } : {}), ...(g.restyle?.error ? { error: g.restyle.error } : {}) };
  } else delete next.restyle;
  return next;
}

/**
 * Retratos da produção do visual na plataforma (opções, escolhido e o "antes"), na pasta da captura, como os das
 * câmeras: o link do HeyGen nunca é gravado. Falha vira nota e a imagem fica sem prévia. Em demonstração, nada.
 */
async function localizeStylingPortraits(deps: Pick<GenerationDeps, 'simulated' | 'savePortrait'>, ctx: { workspaceId: string; userId: string; captureId: string }, next: Generation): Promise<boolean> {
  if (deps.simulated || (!next.styling && !next.restyle)) return false;
  const pctx = { workspaceId: ctx.workspaceId, userId: ctx.userId, privateFolder: `${ctx.workspaceId}/presenter-captures/${ctx.captureId}` };
  const created: string[] = [];
  const notes: string[] = [];
  let changed = false;
  const run = async <T extends { id: string; previewUrl?: string }>(list: T[]): Promise<T[]> => {
    if (!list.some((x) => x.previewUrl && externalHostOf(x.previewUrl))) return list;
    const l = await localizeCameraPortraits(deps.savePortrait, list, pctx);
    created.push(...l.createdAssetIds);
    notes.push(...l.notes);
    changed = true;
    return l.cameras;
  };
  for (const st of [next.styling, next.restyle]) {
    if (!st) continue;
    st.looks = await run(st.looks);
    // o escolhido é cópia de uma opção: leva o retrato dela
    if (st.chosen) {
      const same = st.looks.find((l) => l.id === st.chosen!.id);
      if (same && same.previewUrl !== st.chosen.previewUrl) {
        st.chosen = { ...st.chosen };
        if (same.previewUrl) st.chosen.previewUrl = same.previewUrl;
        else delete st.chosen.previewUrl;
        changed = true;
      }
    }
  }
  if (next.heygen.base) {
    const [base] = await run([next.heygen.base]);
    next.heygen = { ...next.heygen, base: base! };
  }
  if (created.length) next.portraitAssetIds = [...new Set([...(next.portraitAssetIds ?? []), ...created])];
  if (notes.length) next.notes = merge(next.notes, notes);
  return changed;
}

/**
 * Instrutor (marcado como pessoa real) e kit na biblioteca, com as câmeras dadas. Usado ao terminar a geração e ao
 * terminar uma troca de visual (mesmas chaves: o kit novo substitui o antigo só nesse momento).
 */
async function publishToLibrary(deps: Pick<GenerationDeps, 'db'>, actor: { workspaceId: string; userId: string }, capture: { id: string; name: string }, g: Generation, cams: Generation['heygen']['cameras'], baseLookId: string, voiceId: string, studioName: string): Promise<void> {
  const main = cams.find((x) => x.zone === 'center') ?? cams[0]!;
  const label = studioLabelOf(g.studioKey);
  const data: PresenterTemplateData = {
    name: capture.name,
    role: g.role,
    pronoun: g.pronoun,
    baseLookId,
    avatarType: 'photo_avatar',
    voice: { provider: 'elevenlabs', voiceId, voiceName: capture.name },
    cameraKits: [{ studioKey: g.studioKey, cameras: cams as Camera[] }],
    castDetails: 'Conduz todas as falas dos vídeos, em conversa com o aluno; nunca julga.',
    ...(main.previewUrl ? { previewUrl: main.previewUrl } : {}),
    realPerson: { captureId: capture.id },
  };
  const base = await baseKitFor(deps.db, actor.workspaceId, g.studioKey, g.kitKey);
  const kitData = {
    studioKey: g.studioKey,
    presenterKey: g.presenterKey,
    // sem `voiceKey`: o kit usa a voz do próprio instrutor (a clonada), que não entra no catálogo de vozes
    ...(base?.data.brandingKey ? { brandingKey: base.data.brandingKey } : {}),
    ...(base?.data.directionKey ? { directionKey: base.data.directionKey } : {}),
    knowledgeKeys: base?.data.knowledgeKeys ?? [],
    learnerKeys: base?.data.learnerKeys ?? [],
  } as TemplateDataByKind['kit'];
  const note = 'Apresentador real: avatar e voz gerados por IA a partir do rosto e da voz de uma pessoa que autorizou. Os vídeos levam o aviso de apresentador gerado por IA.';
  await library.upsertTemplate(deps.db, { workspaceId: actor.workspaceId, createdBy: actor.userId, template: { kind: 'presenter', key: g.presenterKey, name: `${capture.name} · ${g.role}`.slice(0, 80), description: note, data } });
  await library.upsertTemplate(deps.db, {
    workspaceId: actor.workspaceId,
    createdBy: actor.userId,
    template: { kind: 'kit', key: g.kitKey, name: `Estúdio ${label} · ${capture.name}`.slice(0, 80), description: `${capture.name} (pessoa real, com autorização) no ${studioName}, com a voz clonada${base ? `; marca, direção e regras de "${base.row.name}"` : ''}.`.slice(0, 600), data: kitData },
  });
}

/**
 * Um passo da geração já aprovada (consulta o que está gerando; pede o que falta). Ao terminar: instrutor (marcado
 * como pessoa real) e kit na biblioteca. A foto e as gravações de voz só são lidas do storage no passo que as envia.
 * Num apresentador pronto com troca de visual aberta, o passo anda a troca; as câmeras novas e o kit só passam a valer
 * quando as 3 ficam prontas, e o apresentador continua "pronto" o tempo todo.
 */
export async function advanceGeneration(deps: GenerationDeps, actor: { workspaceId: string; userId: string }, captureId: string, opts: { retryFailed?: boolean } = {}): Promise<GenerationStatus> {
  const { capture, photos, voices } = await loaded(deps.db, actor.workspaceId, captureId);
  const g = capture.generation;
  if (!g) fail('VALIDATION', 'A geração deste apresentador ainda não foi aprovada.');
  if (capture.status === 'ready' && g.published && !g.restyle) return generationStatus(capture);
  if (capture.status === 'failed' && !opts.retryFailed) return generationStatus(capture);
  assertSameMode(g, deps.simulated);
  // a autorização é conferida de novo a cada passo que pode enviar algo
  assertConsentCoversProviders(capture);

  const studio = await studioOf(deps.db, actor.workspaceId, g.studioKey);
  const photo = photos.find((p) => p.id === g.photoAssetId) ?? pickAvatarPhoto(photos);
  const state = stateOf(g);
  const camsReady = state.cameras.length === 3 && state.cameras.every((c) => c.status === 'ready');
  // fase que este passo PODE pedir a fornecedor. Avatar já pedido e câmeras faltando conta como "cameras": a consulta
  // que encontra o avatar pronto pede as câmeras na mesma chamada. A mesma fase repetida não gasta outra vaga do freio.
  // Parado na produção do visual, o passo só consulta (os pedidos de opção passam pelo freio em `requestStyling`).
  const phase = g.restyle
    ? g.restyle.phase === 'chosen' && g.restyle.cameras.length < REAL_PRESENTER_CAMERAS
      ? `restyle-cameras:${g.restyle.round}`
      : null
    : !state.base
      ? 'character'
      : g.styling?.phase === 'choosing'
        ? null
        : state.cameras.length < 3
          ? 'cameras'
          : camsReady && !state.voice
            ? 'voice'
            : null;
  if (opts.retryFailed || phase) deps.wouldSpend(phase ?? 'retry');

  const r = await advanceRealPresenter(
    {
      spec: { captureId: capture.id, name: capture.name, pronoun: g.pronoun, studioLabel: studioLabelOf(g.studioKey), sceneryPrompt: studio.data.sceneryPrompt },
      state,
      workspaceId: actor.workspaceId,
      photoSha256: photo.sha256 ?? photo.id,
      photo: async (): Promise<AvatarPhoto> => {
        let bytes = await deps.readAsset(photo);
        let mediaType = photo.mimeType.toLowerCase();
        if (!/^image\/(png|jpeg)$/.test(mediaType)) {
          bytes = await deps.converter.toJpeg(bytes, mediaType.split('/')[1] ?? 'bin');
          mediaType = 'image/jpeg';
        }
        if (bytes.byteLength > MAX_REFERENCE_BASE64_BYTES) fail('VALIDATION', 'A foto passa de 5 MB depois de preparada para o HeyGen. Envie outra foto de frente.');
        return { base64: Buffer.from(bytes).toString('base64'), mediaType };
      },
      referenceImage: await deps.referenceImageFor(studio.data.imageAssetId!),
      // um arquivo por gravação, na ordem (uma de cada vez: a conversão usa o ffmpeg do servidor)
      voiceSamples: async (): Promise<VoiceSample[]> => {
        const out: VoiceSample[] = [];
        for (const [i, voice] of voices.entries()) {
          const bytes = await deps.readAsset(voice);
          const mime = voice.mimeType.toLowerCase();
          if (mime === 'audio/mpeg') out.push({ bytes, mime, filename: `voz-${i + 1}.mp3` });
          else if (mime === 'audio/wav') out.push({ bytes, mime, filename: `voz-${i + 1}.wav` });
          // gravação do navegador (WebM/Opus ou MP4) e OGG vão como MP3
          else out.push({ bytes: await deps.converter.toMp3(bytes, voice.storageKey.split('.').pop() ?? 'bin'), mime: 'audio/mpeg', filename: `voz-${i + 1}.mp3` });
        }
        return out;
      },
      ...(opts.retryFailed ? { retryFailed: true } : {}),
    },
    { looks: deps.looks, voices: deps.voices },
  );

  const restyling = !!g.restyle;
  const next: Generation = { ...withState(g, r.state, { restyled: r.restyled }), notes: merge(g.notes, r.notes) };
  if (restyling) {
    // erro da troca fica na troca: o apresentador continua pronto, com as câmeras e o kit de antes
    if (next.restyle) {
      if (r.error) next.restyle.error = r.error.slice(0, 500);
      else delete next.restyle.error;
    }
  } else if (r.error) next.error = r.error.slice(0, 500);
  else delete next.error;

  const portraitsChanged = await localizeStylingPortraits(deps, { workspaceId: actor.workspaceId, userId: actor.userId, captureId: capture.id }, next);

  if (r.done && (r.restyled || !restyling)) {
    let cams = next.heygen.cameras;
    // retratos na plataforma, numa pasta da captura (o link do HeyGen vence em dias); em demonstração nada é baixado.
    // Falha aqui não derruba a geração: a câmera fica sem retrato, com nota, e o link externo não é gravado.
    // Na troca, o arquivo leva a rodada no nome: o retrato das câmeras antigas (que cursos ainda usam) não é sobrescrito.
    if (!deps.simulated) {
      const round = r.restyled ? next.styling?.round : undefined;
      const named = round ? cams.map((c) => ({ ...c, id: `${c.id}-v${round}` })) : cams;
      const local = await localizeCameraPortraits(deps.savePortrait, named, { workspaceId: actor.workspaceId, userId: actor.userId, privateFolder: `${actor.workspaceId}/presenter-captures/${capture.id}` });
      cams = local.cameras.map((c, i) => ({ ...c, id: cams[i]!.id }));
      next.heygen = { ...next.heygen, cameras: cams };
      if (local.createdAssetIds.length) next.portraitAssetIds = [...new Set([...(next.portraitAssetIds ?? []), ...local.createdAssetIds])];
      if (local.notes.length) next.notes = merge(next.notes, local.notes);
    }
    // com visual escolhido, o "visual base" do instrutor é ele (novos ângulos saem com a roupa nova)
    const baseLookId = (next.styling?.phase === 'chosen' ? next.styling.chosen?.lookId : undefined) ?? r.state.base!.lookId;
    await publishToLibrary(deps, actor, capture, next, cams, baseLookId, r.state.voice!.voiceId, studio.row.name);
    next.published = true;
    if (r.restyled) next.notes = merge(next.notes, ['Visual trocado: o instrutor e o kit da biblioteca já usam as câmeras novas. Cursos que já aplicaram o kit continuam com as câmeras antigas até o kit ser aplicado de novo.']);
  }

  const status: schema.PresenterCaptureStatus = restyling ? 'ready' : r.step === 'failed' ? 'failed' : r.done ? 'ready' : 'generating';
  if (r.changed || r.done || portraitsChanged || status !== capture.status) {
    await presenterCaptures.saveGeneration(deps.db, { workspaceId: actor.workspaceId, captureId, status, generation: next });
  }
  return generationStatus({ id: capture.id, name: capture.name, status, generation: next });
}

function assertSameMode(g: Generation, simulated: boolean): void {
  if (g.simulated !== simulated) {
    fail('CONFLICT', g.simulated ? 'Esta geração foi feita em modo de demonstração e o servidor agora está no modo real. Apague o avatar de demonstração e aprove de novo para gerar de verdade.' : 'Este apresentador está sendo gerado nos fornecedores reais, mas o servidor está em modo de demonstração.');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Produção do visual

/** Listas fechadas da produção do visual, com os rótulos da tela (a página passa ao componente do navegador). */
export function stylingCatalog() {
  const list = <K extends string>(keys: readonly K[], labels: Record<K, string>) => keys.map((key) => ({ key, label: labels[key] }));
  return {
    outfitGroups: STYLING_OUTFIT_GROUPS.map((g) => ({ label: g.label, options: list(g.outfits, STYLING_LABELS.outfit) })),
    colors: STYLING_COLORS.map((key) => ({ key, label: STYLING_LABELS.color[key], swatch: STYLING_COLOR_SWATCH[key] })),
    hair: list(STYLING_HAIR, STYLING_LABELS.hair),
    beard: list(STYLING_BEARD, STYLING_LABELS.beard),
    makeup: list(STYLING_MAKEUP, STYLING_LABELS.makeup),
    lighting: list(STYLING_LIGHTING, STYLING_LABELS.lighting),
    skin: list(STYLING_SKIN, STYLING_LABELS.skin),
    noteMax: STYLING_NOTE_MAX,
    maxOptions: STYLING_MAX_OPTIONS,
    cameras: REAL_PRESENTER_CAMERAS,
  };
}
export type StylingCatalog = ReturnType<typeof stylingCatalog>;

export interface StylingRequestInput {
  /** opções da tela (conferidas contra as listas fechadas) */
  options: Partial<Record<keyof PresenterStylingOptions, unknown>>;
  /** quantas opções (1 ou 2): cada uma é uma imagem paga */
  count: number;
}

/** Onde cai um pedido de visual: na geração parada na produção, ou numa troca de visual de um apresentador pronto. */
function stylingTarget(capture: Pick<presenterCaptures.CaptureView, 'status' | 'generation'>): 'initial' | 'restyle' {
  const g = capture.generation;
  if (!g) fail('VALIDATION', 'A geração deste apresentador ainda não foi aprovada.');
  if (capture.status === 'ready' && g.published) return 'restyle';
  if (capture.status === 'generating' && g.styling?.phase === 'choosing' && g.heygen.base?.status === 'ready') return 'initial';
  fail('CONFLICT', 'A produção do visual abre depois que o avatar pela foto fica pronto (quando pedida na aprovação) ou com o apresentador pronto.');
}

function parseStyling(input: StylingRequestInput): { options: PresenterStylingOptions; prompt: string; count: number } {
  let options: PresenterStylingOptions;
  try {
    options = normalizeStylingOptions(input.options);
  } catch (e) {
    fail('VALIDATION', e instanceof Error ? e.message : 'Opções de visual inválidas.');
  }
  if (stylingIsNoop(options)) fail('VALIDATION', 'Escolha ao menos uma mudança: roupa, cabelo, barba, maquiagem, luz, retoque ou uma observação.');
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > STYLING_MAX_OPTIONS) fail('VALIDATION', `Peça de 1 a ${STYLING_MAX_OPTIONS} opções de visual.`);
  return { options, prompt: buildStylingPrompt(options), count: input.count };
}

const usdOf = (simulated: boolean, credits: number) => (simulated ? 0 : Math.round(credits * usdPerCredit() * 100) / 100);

/**
 * Orçamento de um pedido de opções de visual (não chama fornecedor nem abre arquivo): quantas imagens, o custo
 * estimado (≈ 1 crédito cada, pela mesma tabela) e, numa troca, o custo das 3 câmeras que serão geradas de novo ao
 * escolher.
 */
export async function quoteStyling(deps: Pick<GenerationDeps, 'db' | 'simulated' | 'budgetCheck'>, workspaceId: string, captureId: string, input: StylingRequestInput) {
  const { capture } = await loaded(deps.db, workspaceId, captureId);
  assertConsentCoversStyling(capture);
  const mode = stylingTarget(capture);
  const g = capture.generation!;
  if (mode === 'restyle' && g.restyle?.phase === 'chosen') fail('CONFLICT', 'As câmeras do visual escolhido já estão sendo geradas. Espere terminar.');
  const { options, count } = parseStyling(input);
  const usd = usdOf(deps.simulated, count);
  const camerasUsd = mode === 'restyle' ? usdOf(deps.simulated, REAL_PRESENTER_CAMERAS) : 0;
  const budget = deps.simulated ? null : await deps.budgetCheck(usd);
  return {
    simulated: deps.simulated,
    mode,
    count,
    summary: stylingSummary(options),
    estimate: {
      heygenCredits: count,
      usd,
      note: deps.simulated
        ? 'Modo de demonstração: nada sai do servidor e nada será cobrado.'
        : `${count === 1 ? 'Uma imagem' : `${count} imagens`} no HeyGen, ≈ 1 crédito de API cada (o valor exato não é documentado). Nada da pessoa sai da plataforma: o visual novo parte do avatar que já está no HeyGen.`,
    },
    /** troca de visual: ao escolher, as 3 câmeras são geradas de novo (aprovação à parte, na escolha) */
    cameras: mode === 'restyle' ? { heygenCredits: REAL_PRESENTER_CAMERAS, usd: camerasUsd } : null,
    budget: budget ? { limitUsd: budget.limitUsd, spentUsd: budget.spentUsd, remainingUsd: budget.remainingUsd, exceeded: budget.exceeded } : null,
    consent: { name: capture.consentName, termVersion: capture.consentTermVersion },
  };
}

/**
 * Pede as opções de visual (PAGO; aprovação explícita na rota). Confere a autorização, o teto de 24 h e o freio de
 * taxa; grava o estado com as gerações pedidas antes de qualquer outro passo, com auditoria sem nome.
 */
export async function requestStyling(deps: GenerationDeps, actor: { workspaceId: string; userId: string }, captureId: string, input: StylingRequestInput): Promise<GenerationStatus> {
  const { capture } = await loaded(deps.db, actor.workspaceId, captureId);
  assertConsentCoversStyling(capture);
  const mode = stylingTarget(capture);
  const g = capture.generation!;
  assertSameMode(g, deps.simulated);
  const target = mode === 'restyle' ? g.restyle : g.styling;
  if (mode === 'restyle' && target?.phase === 'chosen') fail('CONFLICT', 'As câmeras do visual escolhido já estão sendo geradas. Espere terminar.');
  if (target?.looks.some((l) => l.status === 'generating')) fail('CONFLICT', 'Espere as opções em andamento antes de pedir outras.');
  const { options, prompt, count } = parseStyling(input);
  const usd = usdOf(deps.simulated, count);
  if (!deps.simulated) mediaRepo.assertWithinBudget(await deps.budgetCheck(usd));
  const round = Math.max(g.styling?.round ?? 0, g.restyle?.round ?? 0) + 1;
  deps.wouldSpend(`styling:${round}`);
  const r = await requestRealPresenterStyling({ spec: { name: capture.name }, state: stateOf(g), workspaceId: actor.workspaceId, prompt, count, ...(mode === 'restyle' ? { restyle: true } : {}) }, deps.looks);
  const next = withState(g, r.state);
  const request = { options: { ...options }, count, requestedBy: actor.userId, requestedAt: new Date().toISOString() };
  if (mode === 'restyle') next.restyle = { ...next.restyle!, request };
  else next.styling = { ...next.styling!, request };
  await presenterCaptures.saveGeneration(deps.db, {
    workspaceId: actor.workspaceId,
    captureId,
    status: capture.status,
    generation: next,
    expectedStatus: capture.status,
    audit: { actorId: actor.userId, action: 'presenter_capture.styling_request', data: { simulado: deps.simulated, troca: mode === 'restyle', rodada: r.round, imagens: count, estimativaUsd: usd, ...stylingAuditData(options) } },
  });
  return generationStatus({ id: capture.id, name: capture.name, status: capture.status, generation: next });
}

/**
 * Escolhe uma opção pronta. Exige a marcação "a pessoa viu e aprovou este visual" (`personApproved`): sem ela, nada é
 * gravado e o visual não é usado. Grava quem marcou, quando, as opções e a versão do termo, no estado e na auditoria
 * (sem nome). Numa troca de visual, escolher manda gerar as 3 câmeras de novo: é pago e pede `confirmPaid`.
 *
 * Vale também para quem aceitou a versão anterior do termo (`2026-11-22-rascunho-1`, que não fala de ajuste de
 * visual): a aprovação de cada visual pela pessoa é registrada aqui. Ponto a confirmar com o jurídico
 * (`docs/legal/pendencias.md`, seção 14).
 */
export async function chooseStyling(
  deps: Pick<GenerationDeps, 'db' | 'simulated' | 'budgetCheck'>,
  actor: { workspaceId: string; userId: string },
  captureId: string,
  input: { optionId: string; personApproved: boolean; confirmPaid?: boolean },
): Promise<GenerationStatus> {
  const { capture } = await loaded(deps.db, actor.workspaceId, captureId);
  assertConsentCoversStyling(capture);
  const g = capture.generation;
  if (!g) fail('VALIDATION', 'A geração deste apresentador ainda não foi aprovada.');
  const restyle = capture.status === 'ready' && !!g.restyle;
  const target = restyle ? g.restyle : g.styling;
  if (!target || target.phase !== 'choosing') fail('CONFLICT', 'Não há opções de visual esperando escolha.');
  if (input.personApproved !== true) fail('VALIDATION', `Marque que ${capture.consentName} viu e aprovou este visual. Sem essa marcação, o visual não é usado.`);
  if (restyle) {
    if (input.confirmPaid !== true) fail('VALIDATION', `Usar este visual gera de novo as ${REAL_PRESENTER_CAMERAS} câmeras do estúdio, que são pagas. Confirme para continuar.`);
    if (!deps.simulated) mediaRepo.assertWithinBudget(await deps.budgetCheck(usdOf(false, REAL_PRESENTER_CAMERAS)));
  }
  let state: RealPresenterState;
  try {
    state = chooseRealPresenterStyling(stateOf(g), input.optionId, { restyle });
  } catch (e) {
    fail('VALIDATION', e instanceof Error ? e.message : 'Opção de visual inválida.');
  }
  const chosen = (restyle ? state.restyle : state.styling)!.chosen!;
  if (!target.request) fail('CONFLICT', 'O pedido destas opções não foi encontrado. Peça as opções de novo.');
  const approval: schema.PresenterStylingApproval = {
    optionId: chosen.id,
    lookId: chosen.lookId,
    round: target.round,
    options: target.request.options,
    confirmedBy: actor.userId,
    confirmedAt: new Date().toISOString(),
    termVersion: capture.consentTermVersion,
    restyle,
  };
  const next: Generation = { ...withState(g, state), stylingApprovals: [...(g.stylingApprovals ?? []), approval].slice(-20) };
  await presenterCaptures.saveGeneration(deps.db, {
    workspaceId: actor.workspaceId,
    captureId,
    status: capture.status,
    generation: next,
    expectedStatus: capture.status,
    audit: {
      actorId: actor.userId,
      action: 'presenter_capture.styling_approve',
      data: { simulado: g.simulated, troca: restyle, rodada: target.round, aprovadoPelaPessoa: true, termo: capture.consentTermVersion, ...(restyle ? { cameras: REAL_PRESENTER_CAMERAS } : {}), ...stylingAuditData(target.request.options as PresenterStylingOptions) },
    },
  });
  return generationStatus({ id: capture.id, name: capture.name, status: capture.status, generation: next });
}

/** Segue sem produção (geração) ou desiste da troca antes de escolher (apresentador pronto). Não chama fornecedor. */
export async function skipStyling(deps: Pick<GenerationDeps, 'db'>, actor: { workspaceId: string; userId: string }, captureId: string): Promise<GenerationStatus> {
  const capture = await presenterCaptures.getCapture(deps.db, actor.workspaceId, captureId);
  if (!capture) fail('NOT_FOUND', 'Apresentador não encontrado');
  const g = capture.generation;
  if (!g) fail('VALIDATION', 'A geração deste apresentador ainda não foi aprovada.');
  const restyle = capture.status === 'ready' && !!g.restyle;
  let state: RealPresenterState;
  try {
    state = skipRealPresenterStyling(stateOf(g), { restyle });
  } catch (e) {
    fail('CONFLICT', e instanceof Error ? e.message : 'Não foi possível seguir sem produção.');
  }
  const next = withState(g, state);
  await presenterCaptures.saveGeneration(deps.db, { workspaceId: actor.workspaceId, captureId, status: capture.status, generation: next, expectedStatus: capture.status });
  return generationStatus({ id: capture.id, name: capture.name, status: capture.status, generation: next });
}

/**
 * Apaga no fornecedor o que foi criado desta captura (trava 3): a voz no ElevenLabs e o personagem inteiro no HeyGen
 * (o avatar pela foto, as câmeras e os visuais da produção ficam no mesmo personagem: as opções são geradas com o
 * `avatar_id` do avatar pela foto e sem `avatar_group_id`, o que as salva no grupo dele, então apagar o grupo as apaga). O que já não existe lá conta como apagado. Lança sem
 * apagar nada aqui quando o servidor não consegue falar com o fornecedor onde os dados estão.
 */
export async function deleteAtProviders(g: Generation, providers: GenerationProviders | null): Promise<{ heygen: boolean; elevenlabs: boolean }> {
  if (!schema.captureHasProviderArtifacts(g)) return { heygen: false, elevenlabs: false };
  if (!providers || providers.simulated) {
    fail('CONFLICT', 'O avatar e a voz deste apresentador estão nos fornecedores reais (HeyGen e ElevenLabs), mas este servidor está em modo de demonstração ou sem as chaves. Nada foi apagado; faça a exclusão no servidor de produção.');
  }
  let elevenlabs = false;
  if (g.elevenlabs?.voiceId) {
    await providers.voices.deleteVoice(g.elevenlabs.voiceId);
    elevenlabs = true;
  }
  let heygen = false;
  const anyLook = g.heygen.base ?? g.heygen.cameras[0];
  let groupId = g.heygen.groupId;
  if (!groupId && anyLook) {
    // o personagem não chegou a ser gravado: acha pelo visual (404 = não existe mais nada lá)
    try {
      groupId = (await providers.looks.getLookGeneration(anyLook.generationId ?? anyLook.lookId)).groupId;
    } catch (e) {
      if ((e as { status?: number } | null)?.status !== 404) throw e;
      return { heygen: true, elevenlabs };
    }
    if (!groupId) fail('CONFLICT', 'Não foi possível localizar o personagem deste apresentador no HeyGen para apagar. Nada foi apagado aqui; apague o avatar pela conta do HeyGen e tente de novo.');
  }
  if (groupId) {
    await providers.looks.deleteAvatarGroup(groupId);
    heygen = true;
  }
  return { heygen, elevenlabs };
}

/**
 * "Apagar avatar e voz": apaga no fornecedor, apaga os retratos guardados na plataforma, tira o instrutor e o kit da
 * biblioteca e devolve a captura a
 * "aguardando geração" (as fotos, a amostra e a autorização ficam). Cursos que já aplicaram o kit guardam uma cópia
 * das câmeras: os vídeos prontos continuam, mas não dá mais para gerar vídeo novo com elas.
 */
export async function removeGeneration(deps: { db: Database; providers: GenerationProviders | null; storage: StorageAdapter }, actor: { workspaceId: string; userId: string }, captureId: string): Promise<{ heygen: boolean; elevenlabs: boolean; deletedTemplates: number }> {
  const capture = await presenterCaptures.getCapture(deps.db, actor.workspaceId, captureId);
  if (!capture) fail('NOT_FOUND', 'Apresentador não encontrado');
  if (!capture.generation) return { heygen: false, elevenlabs: false, deletedTemplates: 0 };
  // ordem: fornecedor, depois os objetos no storage (retratos do avatar), depois as linhas
  const done = await deleteAtProviders(capture.generation, deps.providers);
  const portraits = await presenterCaptures.generationPortraitFiles(deps.db, actor.workspaceId, captureId);
  if (portraits.some((f) => f.storageProvider !== deps.storage.provider)) fail('CONFLICT', 'Os retratos deste apresentador estão em outro storage, indisponível neste ambiente. O avatar e a voz já foram apagados no fornecedor; tente de novo no servidor de produção.');
  for (const f of portraits) await deps.storage.deleteObject(f.storageKey);
  const { deletedTemplates } = await presenterCaptures.clearGeneration(deps.db, { workspaceId: actor.workspaceId, captureId, actorId: actor.userId, providers: done });
  return { ...done, deletedTemplates };
}
