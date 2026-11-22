import { DomainError, library, media as mediaRepo, presenterCaptures, schema, type Database } from '@lms/db';
import type { Camera, PresenterTemplateData, TemplateDataByKind } from '@lms/course-schema';
import {
  advanceRealPresenter,
  instructorCameraSpecs,
  instructorSlug,
  MAX_REFERENCE_BASE64_BYTES,
  REAL_PRESENTER_LOOKS,
  studioLabelOf,
  type AvatarPhoto,
  type LookGenerator,
  type PhotoAvatarGenerator,
  type RealPresenterState,
  type ReferenceImage,
  type StorageAdapter,
  type VoiceCloner,
  type VoiceSample,
} from '@lms/media';
import { PROVIDER_SHARING_TERM_VERSIONS } from '@/lib/legal/presenter-consent';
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
 */

type Generation = schema.PresenterCaptureGeneration;
type Pronoun = Generation['pronoun'];

export interface GenerationInput {
  role: string;
  pronoun: Pronoun;
  studioKey: string;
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

export interface GenerationStatus {
  captureId: string;
  name: string;
  status: schema.PresenterCaptureStatus;
  step: 'idle' | 'character' | 'cameras' | 'voice' | 'done' | 'failed';
  simulated: boolean;
  presenterKey?: string;
  kitKey?: string;
  error?: string;
  notes: string[];
  base?: { status: string; previewUrl?: string };
  cameras: Array<{ id: string; name: string; zone?: string; status: string; previewUrl?: string }>;
  voice: { status: 'waiting' | 'ready'; requiresVerification?: boolean };
}

export function generationStatus(capture: Pick<presenterCaptures.CaptureView, 'id' | 'name' | 'status' | 'generation'>): GenerationStatus {
  const g = capture.generation;
  if (!g) return { captureId: capture.id, name: capture.name, status: capture.status, step: 'idle', simulated: false, notes: [], cameras: [], voice: { status: 'waiting' } };
  const specs = instructorCameraSpecs({ name: capture.name, studioLabel: studioLabelOf(g.studioKey), camPrefix: instructorSlug(capture.name) || 'real' });
  const cams = g.heygen.cameras;
  const camsReady = cams.length === 3 && cams.every((c) => c.status === 'ready');
  const step: GenerationStatus['step'] =
    capture.status === 'failed' ? 'failed' : capture.status === 'ready' ? 'done' : g.heygen.base?.status !== 'ready' ? 'character' : !camsReady ? 'cameras' : 'voice';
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
    notes: [],
  };
  await presenterCaptures.saveGeneration(deps.db, {
    workspaceId: actor.workspaceId,
    captureId,
    status: 'generating',
    generation,
    expectedStatus: 'awaiting_generation',
    audit: { actorId: actor.userId, action: 'presenter_capture.generate', data: { simulado: deps.simulated, visuais: REAL_PRESENTER_LOOKS, voz: true, estudio: input.studioKey, estimativaUsd: q.estimate.usd, termo: capture.consentTermVersion } },
  });
}

const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])].map((n) => n.slice(0, 300)).slice(-10);

/**
 * Um passo da geração já aprovada (consulta o que está gerando; pede o que falta). Ao terminar: instrutor (marcado
 * como pessoa real) e kit na biblioteca. A foto e as gravações de voz só são lidas do storage no passo que as envia.
 */
export async function advanceGeneration(deps: GenerationDeps, actor: { workspaceId: string; userId: string }, captureId: string, opts: { retryFailed?: boolean } = {}): Promise<GenerationStatus> {
  const { capture, photos, voices } = await loaded(deps.db, actor.workspaceId, captureId);
  const g = capture.generation;
  if (!g) fail('VALIDATION', 'A geração deste apresentador ainda não foi aprovada.');
  if (capture.status === 'ready' && g.published) return generationStatus(capture);
  if (capture.status === 'failed' && !opts.retryFailed) return generationStatus(capture);
  if (g.simulated !== deps.simulated) {
    fail('CONFLICT', g.simulated ? 'Esta geração foi feita em modo de demonstração e o servidor agora está no modo real. Apague o avatar de demonstração e aprove de novo para gerar de verdade.' : 'Este apresentador está sendo gerado nos fornecedores reais, mas o servidor está em modo de demonstração.');
  }
  // a autorização é conferida de novo a cada passo que pode enviar algo
  assertConsentCoversProviders(capture);

  const studio = await studioOf(deps.db, actor.workspaceId, g.studioKey);
  const photo = photos.find((p) => p.id === g.photoAssetId) ?? pickAvatarPhoto(photos);
  const state: RealPresenterState = {
    ...(g.heygen.base ? { base: g.heygen.base } : {}),
    cameras: g.heygen.cameras,
    ...(g.heygen.groupId ? { groupId: g.heygen.groupId } : {}),
    ...(g.elevenlabs ? { voice: g.elevenlabs } : {}),
    ...(g.heygen.baseAttempt ? { baseAttempt: g.heygen.baseAttempt } : {}),
  };
  const camsReady = state.cameras.length === 3 && state.cameras.every((c) => c.status === 'ready');
  // fase que este passo PODE pedir a fornecedor. Avatar já pedido e câmeras faltando conta como "cameras": a consulta
  // que encontra o avatar pronto pede as câmeras na mesma chamada. A mesma fase repetida não gasta outra vaga do freio.
  const phase = !state.base ? 'character' : state.cameras.length < 3 ? 'cameras' : camsReady && !state.voice ? 'voice' : null;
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

  const next: Generation = {
    ...g,
    heygen: { ...(r.state.groupId ? { groupId: r.state.groupId } : {}), ...(r.state.base ? { base: r.state.base } : {}), cameras: r.state.cameras, ...(r.state.baseAttempt ? { baseAttempt: r.state.baseAttempt } : {}) },
    ...(r.state.voice ? { elevenlabs: r.state.voice } : {}),
    notes: merge(g.notes, r.notes),
  };
  if (r.error) next.error = r.error.slice(0, 500);
  else delete next.error;

  if (r.done) {
    let cams = r.state.cameras;
    // retratos na plataforma, numa pasta da captura (o link do HeyGen vence em dias); em demonstração nada é baixado.
    // Falha aqui não derruba a geração: a câmera fica sem retrato, com nota, e o link externo não é gravado.
    if (!deps.simulated) {
      const local = await localizeCameraPortraits(deps.savePortrait, cams, { workspaceId: actor.workspaceId, userId: actor.userId, privateFolder: `${actor.workspaceId}/presenter-captures/${capture.id}` });
      cams = local.cameras;
      next.heygen = { ...next.heygen, cameras: cams };
      if (local.createdAssetIds.length) next.portraitAssetIds = [...new Set([...(g.portraitAssetIds ?? []), ...local.createdAssetIds])];
      if (local.notes.length) next.notes = merge(next.notes, local.notes);
    }
    const main = cams.find((x) => x.zone === 'center') ?? cams[0]!;
    const label = studioLabelOf(g.studioKey);
    const data: PresenterTemplateData = {
      name: capture.name,
      role: g.role,
      pronoun: g.pronoun,
      baseLookId: r.state.base!.lookId,
      avatarType: 'photo_avatar',
      voice: { provider: 'elevenlabs', voiceId: r.state.voice!.voiceId, voiceName: capture.name },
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
      template: { kind: 'kit', key: g.kitKey, name: `Estúdio ${label} · ${capture.name}`.slice(0, 80), description: `${capture.name} (pessoa real, com autorização) no ${studio.row.name}, com a voz clonada${base ? `; marca, direção e regras de "${base.row.name}"` : ''}.`.slice(0, 600), data: kitData },
    });
    next.published = true;
  }

  const status: schema.PresenterCaptureStatus = r.step === 'failed' ? 'failed' : r.done ? 'ready' : 'generating';
  if (r.changed || r.done || status !== capture.status) {
    await presenterCaptures.saveGeneration(deps.db, { workspaceId: actor.workspaceId, captureId, status, generation: next });
  }
  return generationStatus({ id: capture.id, name: capture.name, status, generation: next });
}

/**
 * Apaga no fornecedor o que foi criado desta captura (trava 3): a voz no ElevenLabs e o personagem inteiro no HeyGen
 * (o avatar pela foto e as câmeras ficam no mesmo personagem). O que já não existe lá conta como apagado. Lança sem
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
