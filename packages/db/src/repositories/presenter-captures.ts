import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database, DbOrTx } from '../client';
import { newId } from '../ids';
import { DomainError } from '../errors';
import * as s from '../schema';
import {
  PRESENTER_CAPTURE_LIMITS as LIMITS,
  PRESENTER_CAPTURE_POSES,
  PRESENTER_CONSENT_MODES,
  PRESENTER_VOICE_TAKES,
  captureHasProviderArtifacts,
  type PresenterCaptureGeneration,
  type PresenterCapturePose,
  type PresenterCaptureStatus,
  type PresenterCaptureVoiceTake,
  type PresenterVoiceTake,
  type PresenterConsentMode,
} from '../schema/presenter-capture';

/*
 * Captura de apresentador REAL (fotos do rosto + amostra de voz + autorização). Regras que valem aqui, qualquer que
 * seja a rota que chame:
 *  - sem o aceite do termo (`consent.accepted === true`) nada é gravado;
 *  - de 3 a 6 fotos e de 1 a 3 gravações de voz (10 s a 2 min cada, 3 min somadas);
 *  - sempre com o workspace no filtro;
 *  - este pacote não acessa o storage: quem chama grava os arquivos antes de `createCapture` e apaga os objetos antes
 *    de `deleteCapture` (a lista vem de `captureFiles`).
 * Nenhuma função daqui chama fornecedor. A geração do avatar e da voz (aprovada à parte) grava o andamento por
 * `saveGeneration`; enquanto houver personagem ou voz num fornecedor, a exclusão é recusada até quem chama apagar lá
 * e registrar com `clearGeneration`.
 */

export interface CaptureFileInput {
  mimeType: string;
  sizeBytes: number;
  storageProvider: string;
  storageKey: string;
  sha256: string;
  originalName?: string;
}

export interface CreateCaptureInput {
  /** id já reservado por quem gravou os arquivos (`newCaptureId`): as chaves do storage levam este id */
  id: string;
  workspaceId: string;
  registeredBy: string;
  name: string;
  photos: Array<CaptureFileInput & { pose: PresenterCapturePose }>;
  /** de 1 a 3 gravações de voz, na ordem */
  voices: Array<CaptureFileInput & { durationSeconds: number; take: PresenterVoiceTake }>;
  consent: { accepted: boolean; name: string; mode: PresenterConsentMode; termVersion: string; termSha256: string; at?: Date };
}

export interface CaptureView {
  id: string;
  name: string;
  status: PresenterCaptureStatus;
  photos: Array<{ assetId: string; pose: PresenterCapturePose }>;
  /** primeira gravação (compatibilidade); todas estão em `voiceTakes` */
  voiceAssetId: string;
  /** soma das gravações */
  voiceDurationSeconds: number;
  voiceTakes: PresenterCaptureVoiceTake[];
  consentName: string;
  consentMode: PresenterConsentMode;
  consentAt: string;
  consentTermVersion: string;
  registeredBy: string;
  registeredByName: string | null;
  createdAt: string;
  generation: PresenterCaptureGeneration | null;
}

export const newCaptureId = () => newId('pcap');

function invalid(message: string): never {
  throw new DomainError('VALIDATION', message);
}

/** Confere a captura inteira (sem banco). Lança `DomainError('VALIDATION')` com a primeira regra quebrada. */
export function assertCaptureInput(input: CreateCaptureInput): void {
  // a autorização vem antes de tudo: sem aceite, nem olhamos o resto
  if (input.consent.accepted !== true) invalid('Sem a autorização da pessoa não é possível salvar as fotos e a voz.');
  const consentName = input.consent.name.trim();
  if (consentName.length < LIMITS.consentNameMin || consentName.length > LIMITS.consentNameMax || !/\S\s+\S/.test(consentName)) invalid('Informe o nome completo de quem autoriza (nome e sobrenome).');
  if (!PRESENTER_CONSENT_MODES.includes(input.consent.mode)) invalid('Diga se quem registra é a própria pessoa ou alguém em nome dela.');
  if (!input.consent.termVersion.trim() || !/^[0-9a-f]{64}$/.test(input.consent.termSha256)) invalid('Versão do termo de autorização ausente.');
  const name = input.name.trim();
  if (name.length < 2 || name.length > LIMITS.nameMax) invalid(`O nome do apresentador precisa ter de 2 a ${LIMITS.nameMax} letras.`);
  if (input.photos.length < LIMITS.photosMin || input.photos.length > LIMITS.photosMax) invalid(`Envie de ${LIMITS.photosMin} a ${LIMITS.photosMax} fotos.`);
  for (const p of input.photos) {
    if (!PRESENTER_CAPTURE_POSES.includes(p.pose)) invalid('Pose de foto desconhecida.');
    if (!p.mimeType.startsWith('image/')) invalid('As fotos precisam ser imagens.');
  }
  const fixed = input.photos.filter((p) => p.pose !== 'extra').map((p) => p.pose);
  if (new Set(fixed).size !== fixed.length) invalid('Cada pose aparece uma vez só.');
  if (input.voices.length < 1 || input.voices.length > LIMITS.voiceTakesMax) invalid(`Envie de 1 a ${LIMITS.voiceTakesMax} gravações de voz.`);
  if (new Set(input.voices.map((v) => v.take)).size !== input.voices.length) invalid('Cada gravação de voz aparece uma vez só.');
  let total = 0;
  for (const v of input.voices) {
    if (!PRESENTER_VOICE_TAKES.includes(v.take)) invalid('Gravação de voz desconhecida.');
    const d = v.durationSeconds;
    if (!Number.isFinite(d) || d < LIMITS.voiceMinSeconds) invalid(`Cada gravação de voz precisa ter ao menos ${LIMITS.voiceMinSeconds} segundos.`);
    if (d > LIMITS.voiceMaxSeconds) invalid(`Cada gravação de voz pode ter no máximo ${LIMITS.voiceMaxSeconds / 60} minutos.`);
    if (!v.mimeType.startsWith('audio/')) invalid('A gravação de voz precisa ser um arquivo de áudio.');
    total += d;
  }
  if (total > LIMITS.voiceTotalMaxSeconds) invalid(`As gravações de voz somadas podem ter no máximo ${LIMITS.voiceTotalMaxSeconds / 60} minutos.`);
}

/**
 * Grava a captura: um asset por arquivo (marcado com `metadata.presenterCapture`), a linha com a autorização e a
 * auditoria (sem nome nem arquivo), tudo numa transação. Estado: `awaiting_generation`.
 */
export async function createCapture(db: Database, input: CreateCaptureInput): Promise<CaptureView> {
  assertCaptureInput(input);
  const consentAt = input.consent.at ?? new Date();
  await db.transaction(async (tx) => {
    const photos: Array<{ assetId: string; pose: PresenterCapturePose }> = [];
    for (const p of input.photos) {
      const assetId = newId('ast');
      await tx.insert(s.assets).values({
        id: assetId,
        workspaceId: input.workspaceId,
        kind: 'image',
        source: 'upload',
        mimeType: p.mimeType,
        sizeBytes: p.sizeBytes,
        storageProvider: p.storageProvider,
        storageKey: p.storageKey,
        originalName: p.originalName?.slice(0, 200),
        sha256: p.sha256,
        createdBy: input.registeredBy,
        metadata: { presenterCapture: { captureId: input.id, role: 'photo', pose: p.pose } },
      });
      photos.push({ assetId, pose: p.pose });
    }
    const voiceTakes: PresenterCaptureVoiceTake[] = [];
    for (const v of input.voices) {
      const assetId = newId('ast');
      await tx.insert(s.assets).values({
        id: assetId,
        workspaceId: input.workspaceId,
        kind: 'audio',
        source: 'upload',
        mimeType: v.mimeType,
        sizeBytes: v.sizeBytes,
        storageProvider: v.storageProvider,
        storageKey: v.storageKey,
        originalName: v.originalName?.slice(0, 200),
        sha256: v.sha256,
        durationSeconds: v.durationSeconds,
        createdBy: input.registeredBy,
        metadata: { presenterCapture: { captureId: input.id, role: 'voice', take: v.take } },
      });
      voiceTakes.push({ assetId, take: v.take, durationSeconds: v.durationSeconds });
    }
    const voiceTotal = Math.round(voiceTakes.reduce((n, v) => n + v.durationSeconds, 0) * 10) / 10;
    await tx.insert(s.presenterCaptures).values({
      id: input.id,
      workspaceId: input.workspaceId,
      name: input.name.trim(),
      status: 'awaiting_generation',
      photos,
      voiceAssetId: voiceTakes[0]!.assetId,
      voiceDurationSeconds: voiceTotal,
      voiceTakes,
      consentName: input.consent.name.trim(),
      consentMode: input.consent.mode,
      consentAt,
      consentTermVersion: input.consent.termVersion.trim(),
      consentTermSha256: input.consent.termSha256,
      registeredBy: input.registeredBy,
    });
    await tx.insert(s.auditLogs).values({
      id: newId('aud'),
      workspaceId: input.workspaceId,
      actorId: input.registeredBy,
      action: 'presenter_capture.create',
      entityType: 'presenter_capture',
      entityId: input.id,
      data: { fotos: photos.length, gravacoes: voiceTakes.length, vozSegundos: Math.round(voiceTotal), termo: input.consent.termVersion.trim(), modo: input.consent.mode },
    });
  });
  return (await getCapture(db, input.workspaceId, input.id))!;
}

const cols = {
  id: s.presenterCaptures.id,
  name: s.presenterCaptures.name,
  status: s.presenterCaptures.status,
  photos: s.presenterCaptures.photos,
  voiceAssetId: s.presenterCaptures.voiceAssetId,
  voiceDurationSeconds: s.presenterCaptures.voiceDurationSeconds,
  voiceTakes: s.presenterCaptures.voiceTakes,
  consentName: s.presenterCaptures.consentName,
  consentMode: s.presenterCaptures.consentMode,
  consentAt: s.presenterCaptures.consentAt,
  consentTermVersion: s.presenterCaptures.consentTermVersion,
  registeredBy: s.presenterCaptures.registeredBy,
  registeredByName: s.user.name,
  createdAt: s.presenterCaptures.createdAt,
  generation: s.presenterCaptures.generation,
};

/** Gravações de voz da linha; captura antiga (uma gravação só) vira uma lista de um item. */
function takesOf(r: { voiceTakes: PresenterCaptureVoiceTake[] | null; voiceAssetId: string; voiceDurationSeconds: number }): PresenterCaptureVoiceTake[] {
  return r.voiceTakes?.length ? r.voiceTakes : [{ assetId: r.voiceAssetId, take: 'opening', durationSeconds: Number(r.voiceDurationSeconds) }];
}

function view(r: { [K in keyof typeof cols]: unknown }): CaptureView {
  const row = r as unknown as CaptureView & { voiceTakes: PresenterCaptureVoiceTake[] | null };
  return { ...row, voiceDurationSeconds: Number(r.voiceDurationSeconds), voiceTakes: takesOf(row), consentAt: (r.consentAt as Date).toISOString(), createdAt: (r.createdAt as Date).toISOString() };
}

export async function listCaptures(db: DbOrTx, workspaceId: string): Promise<CaptureView[]> {
  const rows = await db
    .select(cols)
    .from(s.presenterCaptures)
    .leftJoin(s.user, eq(s.user.id, s.presenterCaptures.registeredBy))
    .where(eq(s.presenterCaptures.workspaceId, workspaceId))
    .orderBy(desc(s.presenterCaptures.createdAt))
    .limit(100);
  return rows.map(view);
}

export async function getCapture(db: DbOrTx, workspaceId: string, captureId: string): Promise<CaptureView | null> {
  const [row] = await db
    .select(cols)
    .from(s.presenterCaptures)
    .leftJoin(s.user, eq(s.user.id, s.presenterCaptures.registeredBy))
    .where(and(eq(s.presenterCaptures.workspaceId, workspaceId), eq(s.presenterCaptures.id, captureId)))
    .limit(1);
  return row ? view(row) : null;
}

async function assetIdsOf(db: DbOrTx, workspaceId: string, captureId: string) {
  const [row] = await db
    .select({ photos: s.presenterCaptures.photos, voiceAssetId: s.presenterCaptures.voiceAssetId, voiceDurationSeconds: s.presenterCaptures.voiceDurationSeconds, voiceTakes: s.presenterCaptures.voiceTakes, generation: s.presenterCaptures.generation })
    .from(s.presenterCaptures)
    .where(and(eq(s.presenterCaptures.workspaceId, workspaceId), eq(s.presenterCaptures.id, captureId)))
    .limit(1);
  if (!row) throw new DomainError('NOT_FOUND', 'Apresentador não encontrado');
  return { ids: [...row.photos.map((p) => p.assetId), ...takesOf(row).map((v) => v.assetId), ...portraitIdsOf(row.generation)], generation: row.generation };
}

/** Retratos do avatar guardados na plataforma pela geração (ver `PresenterCaptureGeneration.portraitAssetIds`). */
function portraitIdsOf(g: PresenterCaptureGeneration | null | undefined): string[] {
  return (g?.portraitAssetIds ?? []).filter((id) => typeof id === 'string' && id.length > 0);
}

/**
 * Arquivos dos retratos da geração no storage, para quem chama apagar os OBJETOS antes de `clearGeneration` (que apaga
 * as linhas). Não recusa nada: os retratos saem junto com a geração.
 */
export async function generationPortraitFiles(db: DbOrTx, workspaceId: string, captureId: string): Promise<Array<{ storageProvider: string; storageKey: string }>> {
  const { generation } = await assetIdsOf(db, workspaceId, captureId);
  const ids = portraitIdsOf(generation);
  if (!ids.length) return [];
  return db.select({ storageProvider: s.assets.storageProvider, storageKey: s.assets.storageKey }).from(s.assets).where(and(eq(s.assets.workspaceId, workspaceId), inArray(s.assets.id, ids)));
}

/**
 * Recusa a exclusão enquanto existir avatar ou voz criados em fornecedor a partir desta captura: apagar aqui e deixar
 * o rosto ou a voz clonada lá fora seria uma exclusão pela metade. Quem chama apaga lá e registra com `clearGeneration`.
 */
function assertDeletable(g: PresenterCaptureGeneration | null): void {
  if (captureHasProviderArtifacts(g)) {
    throw new DomainError('CONFLICT', 'Este apresentador tem avatar ou voz criados no fornecedor. Eles precisam ser apagados lá antes; nada foi apagado aqui.');
  }
}

/** Modelos da biblioteca criados a partir da captura (instrutor marcado com `realPerson.captureId` e o kit dele). */
async function deleteCaptureTemplates(tx: DbOrTx, workspaceId: string, captureId: string, g: PresenterCaptureGeneration | null): Promise<number> {
  const presenters = await tx
    .delete(s.libraryTemplates)
    .where(and(eq(s.libraryTemplates.workspaceId, workspaceId), eq(s.libraryTemplates.kind, 'presenter'), sql`${s.libraryTemplates.data} -> 'realPerson' ->> 'captureId' = ${captureId}`))
    .returning({ key: s.libraryTemplates.key });
  const presenterKeys = [...new Set([...presenters.map((p) => p.key), ...(g?.published ? [g.presenterKey] : [])])];
  if (!presenterKeys.length) return 0;
  const kits = await tx
    .delete(s.libraryTemplates)
    .where(and(eq(s.libraryTemplates.workspaceId, workspaceId), eq(s.libraryTemplates.kind, 'kit'), inArray(sql`${s.libraryTemplates.data} ->> 'presenterKey'`, presenterKeys)))
    .returning({ key: s.libraryTemplates.key });
  return presenters.length + kits.length;
}

export interface CaptureAsset {
  id: string;
  mimeType: string;
  sizeBytes: number | null;
  sha256: string | null;
  storageProvider: string;
  storageKey: string;
}

/** A captura com os arquivos (para quem vai ler a foto e a voz do storage na geração aprovada). */
export async function getCaptureWithAssets(
  db: DbOrTx,
  workspaceId: string,
  captureId: string,
): Promise<{ capture: CaptureView; photos: Array<CaptureAsset & { pose: PresenterCapturePose }>; voices: Array<CaptureAsset & { take: PresenterVoiceTake; durationSeconds: number }> } | null> {
  const capture = await getCapture(db, workspaceId, captureId);
  if (!capture) return null;
  const ids = [...capture.photos.map((p) => p.assetId), ...capture.voiceTakes.map((v) => v.assetId)];
  const rows = await db
    .select({ id: s.assets.id, mimeType: s.assets.mimeType, sizeBytes: s.assets.sizeBytes, sha256: s.assets.sha256, storageProvider: s.assets.storageProvider, storageKey: s.assets.storageKey })
    .from(s.assets)
    .where(and(eq(s.assets.workspaceId, workspaceId), inArray(s.assets.id, ids)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const voices = capture.voiceTakes.flatMap((v) => (byId.has(v.assetId) ? [{ ...byId.get(v.assetId)!, take: v.take, durationSeconds: v.durationSeconds }] : []));
  const photos = capture.photos.flatMap((p) => (byId.has(p.assetId) ? [{ ...byId.get(p.assetId)!, pose: p.pose }] : []));
  if (voices.length !== capture.voiceTakes.length || photos.length !== capture.photos.length) throw new DomainError('CONFLICT', 'Os arquivos deste apresentador não estão completos. Nada foi enviado.');
  return { capture, photos, voices };
}

/**
 * Grava o andamento da geração (estado + o que existe em cada fornecedor). `audit` registra a aprovação da ação paga
 * (sem nome nem arquivo). A linha é travada: dois passos ao mesmo tempo não se sobrescrevem às cegas (`expected` é o
 * estado que quem chama leu).
 */
export async function saveGeneration(
  db: Database,
  input: { workspaceId: string; captureId: string; status: PresenterCaptureStatus; generation: PresenterCaptureGeneration; expectedStatus?: PresenterCaptureStatus; audit?: { actorId: string; action: string; data: Record<string, unknown> } },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: s.presenterCaptures.id, status: s.presenterCaptures.status })
      .from(s.presenterCaptures)
      .where(and(eq(s.presenterCaptures.workspaceId, input.workspaceId), eq(s.presenterCaptures.id, input.captureId)))
      .for('update')
      .limit(1);
    if (!row) throw new DomainError('NOT_FOUND', 'Apresentador não encontrado');
    if (input.expectedStatus && row.status !== input.expectedStatus) throw new DomainError('CONFLICT', 'A geração deste apresentador mudou em outra aba. Recarregue a página.');
    await tx.update(s.presenterCaptures).set({ status: input.status, generation: input.generation, updatedAt: new Date() }).where(eq(s.presenterCaptures.id, row.id));
    if (input.audit) {
      await tx.insert(s.auditLogs).values({ id: newId('aud'), workspaceId: input.workspaceId, actorId: input.audit.actorId, action: input.audit.action, entityType: 'presenter_capture', entityId: row.id, data: input.audit.data });
    }
  });
}

/**
 * Depois de apagar o personagem e a voz no fornecedor (quem chama apaga): tira da biblioteca o instrutor e o kit
 * criados desta captura, zera a geração e volta a captura para `awaiting_generation`. Fica a auditoria, sem nome.
 */
export async function clearGeneration(db: Database, input: { workspaceId: string; captureId: string; actorId: string; providers: { heygen: boolean; elevenlabs: boolean } }): Promise<{ deletedTemplates: number }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: s.presenterCaptures.id, generation: s.presenterCaptures.generation })
      .from(s.presenterCaptures)
      .where(and(eq(s.presenterCaptures.workspaceId, input.workspaceId), eq(s.presenterCaptures.id, input.captureId)))
      .for('update')
      .limit(1);
    if (!row) throw new DomainError('NOT_FOUND', 'Apresentador não encontrado');
    const deletedTemplates = await deleteCaptureTemplates(tx, input.workspaceId, row.id, row.generation);
    // retratos do avatar guardados na plataforma (os objetos no storage já foram apagados por quem chama)
    const portraits = portraitIdsOf(row.generation);
    if (portraits.length) await tx.delete(s.assets).where(and(eq(s.assets.workspaceId, input.workspaceId), inArray(s.assets.id, portraits)));
    await tx.update(s.presenterCaptures).set({ status: 'awaiting_generation', generation: null, updatedAt: new Date() }).where(eq(s.presenterCaptures.id, row.id));
    await tx.insert(s.auditLogs).values({
      id: newId('aud'),
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: 'presenter_capture.generation_delete',
      entityType: 'presenter_capture',
      entityId: row.id,
      data: { simulado: row.generation?.simulated ?? false, heygen: input.providers.heygen, elevenlabs: input.providers.elevenlabs, modelos: deletedTemplates, retratos: portraits.length },
    });
    return { deletedTemplates };
  });
}

/**
 * Arquivos da captura no storage (fotos, voz e os retratos do avatar guardados pela geração), para quem chama apagar os OBJETOS antes de `deleteCapture`.
 * Já recusa aqui o que `deleteCapture` recusaria, para nenhum arquivo ser apagado de uma captura que vai ficar.
 */
export async function captureFiles(db: DbOrTx, workspaceId: string, captureId: string): Promise<Array<{ storageProvider: string; storageKey: string }>> {
  const { ids, generation } = await assetIdsOf(db, workspaceId, captureId);
  assertDeletable(generation);
  return db.select({ storageProvider: s.assets.storageProvider, storageKey: s.assets.storageKey }).from(s.assets).where(and(eq(s.assets.workspaceId, workspaceId), inArray(s.assets.id, ids)));
}

/**
 * Apaga o registro da captura (com a autorização) e as linhas dos arquivos. Os objetos no storage já devem ter sido
 * apagados por quem chama. Fica só uma linha de auditoria, sem nome: quem apagou, quando e de qual versão do termo.
 * Mesma recusa de `captureFiles` (avatar ou voz já criados em fornecedor).
 */
export async function deleteCapture(db: Database, input: { workspaceId: string; captureId: string; actorId: string; reason?: string }): Promise<{ deletedAssets: number }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(s.presenterCaptures)
      .where(and(eq(s.presenterCaptures.workspaceId, input.workspaceId), eq(s.presenterCaptures.id, input.captureId)))
      .for('update')
      .limit(1);
    if (!row) throw new DomainError('NOT_FOUND', 'Apresentador não encontrado');
    assertDeletable(row.generation);
    // fotos, gravações e os retratos do avatar que a geração guardou na plataforma
    const ids = [...row.photos.map((p) => p.assetId), ...takesOf(row).map((v) => v.assetId), ...portraitIdsOf(row.generation)];
    // instrutor e kit criados desta captura (geração simulada, ou sobra de uma limpeza interrompida) saem junto
    const templates = await deleteCaptureTemplates(tx, input.workspaceId, row.id, row.generation);
    await tx.delete(s.presenterCaptures).where(eq(s.presenterCaptures.id, row.id));
    const gone = await tx.delete(s.assets).where(and(eq(s.assets.workspaceId, input.workspaceId), inArray(s.assets.id, ids))).returning({ id: s.assets.id });
    await tx.insert(s.auditLogs).values({
      id: newId('aud'),
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: 'presenter_capture.delete',
      entityType: 'presenter_capture',
      entityId: row.id,
      data: { motivo: input.reason ?? 'pedido pela tela do estúdio', arquivos: gone.length, modelos: templates, termo: row.consentTermVersion, autorizadoEm: row.consentAt.toISOString() },
    });
    return { deletedAssets: gone.length };
  });
}
