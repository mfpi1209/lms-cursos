import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { resetDatabase } from './setup';
import { DomainError, newId, schema as s, type Database } from '../src';
import { findAssetsBySha256, listAssets } from '../src/repositories/media';
import { assertCaptureInput, captureFiles, createCapture, deleteCapture, getCapture, listCaptures, newCaptureId, type CreateCaptureInput } from '../src/repositories/presenter-captures';
import type { SeedResult } from '../src/seed/seed';

/*
 * Captura de apresentador real: sem aceite não grava; limites de fotos e de voz; os arquivos ficam fora da biblioteca
 * de mídia comum; excluir apaga a captura, a autorização e os assets e deixa só a auditoria (sem nome).
 */

let db: Database;
let close: () => Promise<void>;
let seeded: SeedResult;
let authorId: string;
let otherWorkspaceId: string;

const SHA = (c: string) => c.repeat(64).slice(0, 64);
const POSES = ['front', 'three_quarter', 'profile_left', 'profile_right', 'up', 'extra'] as const;

function input(over: Partial<CreateCaptureInput> = {}, photoCount = 5): CreateCaptureInput {
  const id = over.id ?? newCaptureId();
  return {
    id,
    workspaceId: seeded.workspaceId,
    registeredBy: authorId,
    name: 'Nanda',
    photos: POSES.slice(0, photoCount).map((pose, i) => ({ pose, mimeType: 'image/jpeg', sizeBytes: 1000 + i, storageProvider: 'local', storageKey: `${seeded.workspaceId}/presenter-captures/${id}/foto-${i + 1}-${pose}.jpg`, sha256: SHA(String(i + 1)), originalName: `IMG_${i}.jpg` })),
    voice: { mimeType: 'audio/webm', sizeBytes: 5000, storageProvider: 'local', storageKey: `${seeded.workspaceId}/presenter-captures/${id}/voz.webm`, sha256: SHA('a'), durationSeconds: 42.5 },
    consent: { accepted: true, name: 'Fernanda Souza Lima', mode: 'on_behalf', termVersion: '2026-11-22-rascunho-1', termSha256: SHA('b') },
    ...over,
  };
}

const counts = async () => ({
  captures: (await db.select({ id: s.presenterCaptures.id }).from(s.presenterCaptures)).length,
  assets: (await db.select({ id: s.assets.id }).from(s.assets)).length,
});

const rejects = async (p: Promise<unknown> | (() => unknown), code: string, re?: RegExp) => {
  let err: unknown;
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(DomainError);
  expect((err as DomainError).code).toBe(code);
  if (re) expect((err as DomainError).message).toMatch(re);
};

beforeAll(async () => {
  ({ db, close, seeded } = await resetDatabase());
  authorId = seeded.users['autor@demo.local']!;
  otherWorkspaceId = newId('wsp');
  await db.insert(s.workspaces).values({ id: otherWorkspaceId, name: 'Outro', slug: 'outro' });
});
afterAll(async () => {
  await close();
});

describe('autorização', () => {
  it('sem o aceite nada é gravado (nem assets, nem captura, nem auditoria)', async () => {
    const before = await counts();
    const base = input();
    await rejects(createCapture(db, { ...base, consent: { ...base.consent, accepted: false } }), 'VALIDATION', /autorização/);
    // "true" como texto, 1, undefined: só o booleano true vale
    for (const accepted of ['true', 1, undefined]) await rejects(createCapture(db, { ...base, consent: { ...base.consent, accepted: accepted as unknown as boolean } }), 'VALIDATION', /autorização/);
    expect(await counts()).toEqual(before);
    expect(await db.select().from(s.auditLogs).where(eq(s.auditLogs.entityType, 'presenter_capture'))).toHaveLength(0);
  });

  it('exige o nome de quem autoriza, o modo e a versão do termo', async () => {
    const base = input();
    await rejects(() => assertCaptureInput({ ...base, consent: { ...base.consent, name: 'Ana' } }), 'VALIDATION', /nome completo/);
    await rejects(() => assertCaptureInput({ ...base, consent: { ...base.consent, mode: 'outro' as never } }), 'VALIDATION');
    await rejects(() => assertCaptureInput({ ...base, consent: { ...base.consent, termVersion: ' ' } }), 'VALIDATION', /termo/);
    await rejects(() => assertCaptureInput({ ...base, consent: { ...base.consent, termSha256: 'abc' } }), 'VALIDATION', /termo/);
  });
});

describe('limites', () => {
  it('de 3 a 6 fotos, cada pose uma vez', async () => {
    await rejects(() => assertCaptureInput(input({}, 2)), 'VALIDATION', /3 a 6 fotos/);
    const seven = input({}, 6);
    seven.photos.push({ ...seven.photos[5]!, sha256: SHA('9') });
    await rejects(() => assertCaptureInput(seven), 'VALIDATION', /3 a 6 fotos/);
    const dup = input({}, 3);
    dup.photos[2]!.pose = 'front';
    await rejects(() => assertCaptureInput(dup), 'VALIDATION', /uma vez/);
    expect(() => assertCaptureInput(input({}, 3))).not.toThrow();
    expect(() => assertCaptureInput(input({}, 6))).not.toThrow();
  });

  it('voz de 10 s a 2 min, e só áudio', async () => {
    const base = input();
    await rejects(() => assertCaptureInput({ ...base, voice: { ...base.voice, durationSeconds: 9.9 } }), 'VALIDATION', /10 segundos/);
    await rejects(() => assertCaptureInput({ ...base, voice: { ...base.voice, durationSeconds: 120.1 } }), 'VALIDATION', /2 minutos/);
    await rejects(() => assertCaptureInput({ ...base, voice: { ...base.voice, durationSeconds: Number.NaN } }), 'VALIDATION');
    await rejects(() => assertCaptureInput({ ...base, voice: { ...base.voice, mimeType: 'video/mp4' } }), 'VALIDATION', /áudio/);
    expect(() => assertCaptureInput({ ...base, voice: { ...base.voice, durationSeconds: 10 } })).not.toThrow();
    expect(() => assertCaptureInput({ ...base, voice: { ...base.voice, durationSeconds: 120 } })).not.toThrow();
  });
});

describe('gravar, listar e excluir', () => {
  let captureId: string;

  it('grava "aguardando geração" com quem autorizou, quando, a versão do termo e quem registrou', async () => {
    const at = new Date('2026-11-22T15:00:00Z');
    const base = input();
    const c = await createCapture(db, { ...base, consent: { ...base.consent, at } });
    captureId = c.id;
    expect(c).toMatchObject({ name: 'Nanda', status: 'awaiting_generation', voiceDurationSeconds: 42.5, consentName: 'Fernanda Souza Lima', consentMode: 'on_behalf', consentAt: at.toISOString(), consentTermVersion: '2026-11-22-rascunho-1', registeredBy: authorId, registeredByName: 'Bruno Autor' });
    expect(c.photos.map((p) => p.pose)).toEqual(['front', 'three_quarter', 'profile_left', 'profile_right', 'up']);

    const [row] = await db.select().from(s.presenterCaptures).where(eq(s.presenterCaptures.id, c.id));
    expect(row!.consentTermSha256).toBe(SHA('b'));
    expect(row!.generation).toBeNull();

    // cada arquivo é um asset marcado; a voz leva a duração
    const assets = await db.select().from(s.assets).where(eq(s.assets.workspaceId, seeded.workspaceId));
    const mine = assets.filter((a) => a.metadata?.presenterCapture?.captureId === c.id);
    expect(mine).toHaveLength(6);
    expect(mine.filter((a) => a.kind === 'image' && a.metadata!.presenterCapture!.role === 'photo')).toHaveLength(5);
    const voice = mine.find((a) => a.kind === 'audio')!;
    expect(voice.metadata!.presenterCapture).toEqual({ captureId: c.id, role: 'voice' });
    expect(voice.durationSeconds).toBe(42.5);

    // auditoria sem o nome da pessoa
    const [audit] = await db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, c.id));
    expect(audit).toMatchObject({ action: 'presenter_capture.create', actorId: authorId, workspaceId: seeded.workspaceId });
    expect(JSON.stringify(audit!.data)).not.toMatch(/Fernanda|Nanda/);
  });

  it('as fotos e a voz não aparecem na biblioteca de mídia nem no reaproveitamento por conteúdo', async () => {
    const common = newId('ast');
    await db.insert(s.assets).values({ id: common, workspaceId: seeded.workspaceId, kind: 'image', mimeType: 'image/jpeg', sizeBytes: 10, storageProvider: 'local', storageKey: 'k/comum.jpg', sha256: SHA('1') });
    const images = await listAssets(db, seeded.workspaceId, 'image');
    expect(images.map((a) => a.id)).toContain(common);
    expect(images.some((a) => a.metadata?.presenterCapture)).toBe(false);
    expect((await listAssets(db, seeded.workspaceId)).some((a) => a.metadata?.presenterCapture)).toBe(false);
    expect((await listAssets(db, seeded.workspaceId, 'audio')).some((a) => a.metadata?.presenterCapture)).toBe(false);
    // mesma foto (sha256 "1…") existe na captura e na mídia comum: só a comum é devolvida
    expect((await findAssetsBySha256(db, seeded.workspaceId, SHA('1'), 'image')).map((a) => a.id)).toEqual([common]);
    expect(await findAssetsBySha256(db, seeded.workspaceId, SHA('a'))).toEqual([]);
  });

  it('outro workspace não vê, não lista os arquivos e não exclui', async () => {
    expect(await getCapture(db, otherWorkspaceId, captureId)).toBeNull();
    expect(await listCaptures(db, otherWorkspaceId)).toEqual([]);
    await rejects(captureFiles(db, otherWorkspaceId, captureId), 'NOT_FOUND');
    await rejects(deleteCapture(db, { workspaceId: otherWorkspaceId, captureId, actorId: authorId }), 'NOT_FOUND');
    expect((await listCaptures(db, seeded.workspaceId)).map((c) => c.id)).toEqual([captureId]);
  });

  it('com avatar ou voz já criados em fornecedor, a exclusão é recusada antes de qualquer arquivo ser apagado', async () => {
    await db.update(s.presenterCaptures).set({ generation: { elevenlabs: { voiceId: 'voz_clonada' } } }).where(eq(s.presenterCaptures.id, captureId));
    await rejects(captureFiles(db, seeded.workspaceId, captureId), 'CONFLICT', /fornecedor/);
    await rejects(deleteCapture(db, { workspaceId: seeded.workspaceId, captureId, actorId: authorId }), 'CONFLICT', /fornecedor/);
    expect(await getCapture(db, seeded.workspaceId, captureId)).not.toBeNull();
    await db.update(s.presenterCaptures).set({ generation: null }).where(eq(s.presenterCaptures.id, captureId));
  });

  it('excluir devolve os arquivos a apagar, some com a captura, a autorização e os assets, e deixa a auditoria sem nome', async () => {
    const files = await captureFiles(db, seeded.workspaceId, captureId);
    expect(files).toHaveLength(6);
    expect(files.every((f) => f.storageKey.includes(`/presenter-captures/${captureId}/`))).toBe(true);

    const adminId = seeded.users['admin@demo.local']!;
    expect(await deleteCapture(db, { workspaceId: seeded.workspaceId, captureId, actorId: adminId })).toEqual({ deletedAssets: 6 });
    expect(await getCapture(db, seeded.workspaceId, captureId)).toBeNull();
    const left = await db.select().from(s.assets).where(eq(s.assets.workspaceId, seeded.workspaceId));
    expect(left.some((a) => a.metadata?.presenterCapture)).toBe(false);

    const audits = await db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, captureId));
    expect(audits.map((a) => a.action).sort()).toEqual(['presenter_capture.create', 'presenter_capture.delete']);
    const del = audits.find((a) => a.action === 'presenter_capture.delete')!;
    expect(del.actorId).toBe(adminId);
    expect(del.data).toMatchObject({ arquivos: 6, termo: '2026-11-22-rascunho-1' });
    expect(JSON.stringify(audits.map((a) => a.data))).not.toMatch(/Fernanda|Nanda/);

    await rejects(deleteCapture(db, { workspaceId: seeded.workspaceId, captureId, actorId: adminId }), 'NOT_FOUND');
  });
});
