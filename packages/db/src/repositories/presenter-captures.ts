import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Database, DbOrTx } from '../client';
import { newId } from '../ids';
import { DomainError } from '../errors';
import * as s from '../schema';
import {
  PRESENTER_CAPTURE_LIMITS as LIMITS,
  PRESENTER_CAPTURE_POSES,
  PRESENTER_CONSENT_MODES,
  type PresenterCapturePose,
  type PresenterCaptureStatus,
  type PresenterConsentMode,
} from '../schema/presenter-capture';

/*
 * Captura de apresentador REAL (fotos do rosto + amostra de voz + autorização). Regras que valem aqui, qualquer que
 * seja a rota que chame:
 *  - sem o aceite do termo (`consent.accepted === true`) nada é gravado;
 *  - de 3 a 6 fotos e uma amostra de voz de 10 s a 2 min;
 *  - sempre com o workspace no filtro;
 *  - este pacote não acessa o storage: quem chama grava os arquivos antes de `createCapture` e apaga os objetos antes
 *    de `deleteCapture` (a lista vem de `captureFiles`).
 * Nenhuma função daqui chama fornecedor: o estado gravado é sempre `awaiting_generation`.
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
  voice: CaptureFileInput & { durationSeconds: number };
  consent: { accepted: boolean; name: string; mode: PresenterConsentMode; termVersion: string; termSha256: string; at?: Date };
}

export interface CaptureView {
  id: string;
  name: string;
  status: PresenterCaptureStatus;
  photos: Array<{ assetId: string; pose: PresenterCapturePose }>;
  voiceAssetId: string;
  voiceDurationSeconds: number;
  consentName: string;
  consentMode: PresenterConsentMode;
  consentAt: string;
  consentTermVersion: string;
  registeredBy: string;
  registeredByName: string | null;
  createdAt: string;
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
  if (consentName.length < LIMITS.consentNameMin || consentName.length > LIMITS.consentNameMax) invalid('Informe o nome completo de quem autoriza.');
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
  const d = input.voice.durationSeconds;
  if (!Number.isFinite(d) || d < LIMITS.voiceMinSeconds) invalid(`A amostra de voz precisa ter ao menos ${LIMITS.voiceMinSeconds} segundos.`);
  if (d > LIMITS.voiceMaxSeconds) invalid(`A amostra de voz pode ter no máximo ${LIMITS.voiceMaxSeconds / 60} minutos.`);
  if (!input.voice.mimeType.startsWith('audio/')) invalid('A amostra de voz precisa ser um arquivo de áudio.');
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
    const voiceAssetId = newId('ast');
    await tx.insert(s.assets).values({
      id: voiceAssetId,
      workspaceId: input.workspaceId,
      kind: 'audio',
      source: 'upload',
      mimeType: input.voice.mimeType,
      sizeBytes: input.voice.sizeBytes,
      storageProvider: input.voice.storageProvider,
      storageKey: input.voice.storageKey,
      originalName: input.voice.originalName?.slice(0, 200),
      sha256: input.voice.sha256,
      durationSeconds: input.voice.durationSeconds,
      createdBy: input.registeredBy,
      metadata: { presenterCapture: { captureId: input.id, role: 'voice' } },
    });
    await tx.insert(s.presenterCaptures).values({
      id: input.id,
      workspaceId: input.workspaceId,
      name: input.name.trim(),
      status: 'awaiting_generation',
      photos,
      voiceAssetId,
      voiceDurationSeconds: input.voice.durationSeconds,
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
      data: { fotos: photos.length, vozSegundos: Math.round(input.voice.durationSeconds), termo: input.consent.termVersion.trim(), modo: input.consent.mode },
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
  consentName: s.presenterCaptures.consentName,
  consentMode: s.presenterCaptures.consentMode,
  consentAt: s.presenterCaptures.consentAt,
  consentTermVersion: s.presenterCaptures.consentTermVersion,
  registeredBy: s.presenterCaptures.registeredBy,
  registeredByName: s.user.name,
  createdAt: s.presenterCaptures.createdAt,
};

function view(r: { [K in keyof typeof cols]: unknown }): CaptureView {
  return { ...(r as unknown as CaptureView), voiceDurationSeconds: Number(r.voiceDurationSeconds), consentAt: (r.consentAt as Date).toISOString(), createdAt: (r.createdAt as Date).toISOString() };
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
    .select({ photos: s.presenterCaptures.photos, voiceAssetId: s.presenterCaptures.voiceAssetId, generation: s.presenterCaptures.generation })
    .from(s.presenterCaptures)
    .where(and(eq(s.presenterCaptures.workspaceId, workspaceId), eq(s.presenterCaptures.id, captureId)))
    .limit(1);
  if (!row) throw new DomainError('NOT_FOUND', 'Apresentador não encontrado');
  return { ids: [...row.photos.map((p) => p.assetId), row.voiceAssetId], generation: row.generation };
}

/**
 * Recusa a exclusão enquanto existir avatar ou voz criados em fornecedor a partir desta captura (passo seguinte):
 * apagar aqui e deixar o rosto ou a voz clonada lá fora seria uma exclusão pela metade.
 */
function assertDeletable(g: s.PresenterCaptureGeneration | null): void {
  if (g && (g.heygen?.avatarGroupId || g.heygen?.lookIds?.length || g.elevenlabs?.voiceId)) {
    throw new DomainError('CONFLICT', 'Este apresentador já tem avatar ou voz criados no fornecedor. Apague primeiro lá (a exclusão automática no fornecedor ainda não existe) e tente de novo.');
  }
}

/**
 * Arquivos da captura no storage (fotos e voz), para quem chama apagar os OBJETOS antes de `deleteCapture`.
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
    const ids = [...row.photos.map((p) => p.assetId), row.voiceAssetId];
    await tx.delete(s.presenterCaptures).where(eq(s.presenterCaptures.id, row.id));
    const gone = await tx.delete(s.assets).where(and(eq(s.assets.workspaceId, input.workspaceId), inArray(s.assets.id, ids))).returning({ id: s.assets.id });
    await tx.insert(s.auditLogs).values({
      id: newId('aud'),
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: 'presenter_capture.delete',
      entityType: 'presenter_capture',
      entityId: row.id,
      data: { motivo: input.reason ?? 'pedido pela tela do estúdio', arquivos: gone.length, termo: row.consentTermVersion, autorizadoEm: row.consentAt.toISOString() },
    });
    return { deletedAssets: gone.length };
  });
}
