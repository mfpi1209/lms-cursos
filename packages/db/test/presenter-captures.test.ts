import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { resetDatabase } from './setup';
import { DomainError, newId, schema as s, type Database } from '../src';
import { findAssetsBySha256, listAssets } from '../src/repositories/media';
import { assertCaptureInput, captureFiles, clearGeneration, createCapture, deleteCapture, generationPortraitFiles, getCapture, getCaptureWithAssets, listCaptures, newCaptureId, saveGeneration, type CreateCaptureInput } from '../src/repositories/presenter-captures';
import { getTemplate, upsertTemplate } from '../src/repositories/library';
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
    voices: [{ take: 'opening', mimeType: 'audio/webm', sizeBytes: 5000, storageProvider: 'local', storageKey: `${seeded.workspaceId}/presenter-captures/${id}/voz-1-opening.webm`, sha256: SHA('a'), durationSeconds: 42.5 }],
    consent: { accepted: true, name: 'Fernanda Souza Lima', mode: 'on_behalf', termVersion: '2026-11-22-rascunho-1', termSha256: SHA('b') },
    ...over,
  };
}

const TAKES = ['opening', 'explaining', 'asking'] as const;

/** `n` gravações de voz (uma por tipo, na ordem), com as durações dadas */
function voices(id: string, durations: number[]): CreateCaptureInput['voices'] {
  return durations.map((durationSeconds, i) => ({ take: TAKES[i % 3]!, mimeType: 'audio/webm', sizeBytes: 5000 + i, storageProvider: 'local', storageKey: `${seeded.workspaceId}/presenter-captures/${id}/voz-${i + 1}-${TAKES[i % 3]}.webm`, sha256: SHA(String.fromCharCode(97 + i)), durationSeconds }));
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
    await rejects(() => assertCaptureInput({ ...base, consent: { ...base.consent, name: 'Marcelo' } }), 'VALIDATION', /nome e sobrenome/);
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

  it('cada gravação de voz de 10 s a 2 min, e só áudio', async () => {
    const base = input();
    const v = base.voices[0]!;
    const one = (over: Partial<typeof v>) => ({ ...base, voices: [{ ...v, ...over }] });
    await rejects(() => assertCaptureInput(one({ durationSeconds: 9.9 })), 'VALIDATION', /10 segundos/);
    await rejects(() => assertCaptureInput(one({ durationSeconds: 120.1 })), 'VALIDATION', /2 minutos/);
    await rejects(() => assertCaptureInput(one({ durationSeconds: Number.NaN })), 'VALIDATION');
    await rejects(() => assertCaptureInput(one({ mimeType: 'video/mp4' })), 'VALIDATION', /áudio/);
    expect(() => assertCaptureInput(one({ durationSeconds: 10 }))).not.toThrow();
    expect(() => assertCaptureInput(one({ durationSeconds: 120 }))).not.toThrow();
    // a regra vale para cada uma, não só para a primeira
    await rejects(() => assertCaptureInput({ ...base, voices: voices(base.id, [60, 9]) }), 'VALIDATION', /10 segundos/);
    await rejects(() => assertCaptureInput({ ...base, voices: voices(base.id, [30, 30, 121]) }), 'VALIDATION', /2 minutos/);
  });

  it('de 1 a 3 gravações, cada tipo uma vez, somando até 3 min', async () => {
    const base = input();
    for (const n of [1, 2, 3]) expect(() => assertCaptureInput({ ...base, voices: voices(base.id, Array(n).fill(40)) })).not.toThrow();
    await rejects(() => assertCaptureInput({ ...base, voices: [] }), 'VALIDATION', /1 a 3 gravações/);
    await rejects(() => assertCaptureInput({ ...base, voices: voices(base.id, [20, 20, 20, 20]) }), 'VALIDATION', /1 a 3 gravações/);
    const dup = voices(base.id, [30, 30]);
    dup[1]!.take = 'opening';
    await rejects(() => assertCaptureInput({ ...base, voices: dup }), 'VALIDATION', /uma vez/);
    const unknown = voices(base.id, [30]);
    unknown[0]!.take = 'singing' as never;
    await rejects(() => assertCaptureInput({ ...base, voices: unknown }), 'VALIDATION', /desconhecida/);
    expect(() => assertCaptureInput({ ...base, voices: voices(base.id, [60, 60, 60]) })).not.toThrow();
    await rejects(() => assertCaptureInput({ ...base, voices: voices(base.id, [60, 60, 60.5]) }), 'VALIDATION', /3 minutos/);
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
    expect(c.voiceTakes).toEqual([{ assetId: c.voiceAssetId, take: 'opening', durationSeconds: 42.5 }]);

    const [row] = await db.select().from(s.presenterCaptures).where(eq(s.presenterCaptures.id, c.id));
    expect(row!.consentTermSha256).toBe(SHA('b'));
    expect(row!.generation).toBeNull();

    // cada arquivo é um asset marcado; a voz leva a duração
    const assets = await db.select().from(s.assets).where(eq(s.assets.workspaceId, seeded.workspaceId));
    const mine = assets.filter((a) => a.metadata?.presenterCapture?.captureId === c.id);
    expect(mine).toHaveLength(6);
    expect(mine.filter((a) => a.kind === 'image' && a.metadata!.presenterCapture!.role === 'photo')).toHaveLength(5);
    const voice = mine.find((a) => a.kind === 'audio')!;
    expect(voice.metadata!.presenterCapture).toEqual({ captureId: c.id, role: 'voice', take: 'opening' });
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

  const generation = (over: Partial<s.PresenterCaptureGeneration> = {}): s.PresenterCaptureGeneration => ({
    approvedBy: authorId,
    approvedAt: '2026-11-22T15:00:00.000Z',
    simulated: false,
    studioKey: 'estudio-jovem-8',
    role: 'Sua orientadora',
    pronoun: 'she',
    presenterKey: 'real-nanda-test',
    kitKey: 'estudio8-real-nanda-test',
    photoAssetId: 'ast_x',
    heygen: { cameras: [] },
    notes: [],
    ...over,
  });
  const publish = async () => {
    await upsertTemplate(db, { workspaceId: seeded.workspaceId, createdBy: authorId, template: { kind: 'presenter', key: 'real-nanda-test', name: 'Nanda · Sua orientadora', data: { name: 'Nanda', role: 'Sua orientadora', pronoun: 'she', voice: { provider: 'elevenlabs', voiceId: 'voz_clonada' }, realPerson: { captureId } } } });
    await upsertTemplate(db, { workspaceId: seeded.workspaceId, createdBy: authorId, template: { kind: 'kit', key: 'estudio8-real-nanda-test', name: 'Estúdio 8 · Nanda', data: { studioKey: 'estudio-jovem-8', presenterKey: 'real-nanda-test' } } });
    // um instrutor fictício e o kit dele, que não podem ser tocados
    await upsertTemplate(db, { workspaceId: seeded.workspaceId, createdBy: authorId, template: { kind: 'presenter', key: 'instrutor-ficticio-test', name: 'Fictício', data: { name: 'Fictício', role: 'Seu orientador', pronoun: 'he', voice: { provider: 'elevenlabs', voiceId: 'voz_catalogo' } } } });
    await upsertTemplate(db, { workspaceId: seeded.workspaceId, createdBy: authorId, template: { kind: 'kit', key: 'estudio8-ficticio-test', name: 'Estúdio 8 · Fictício', data: { studioKey: 'estudio-jovem-8', presenterKey: 'instrutor-ficticio-test' } } });
  };

  it('a geração aprovada grava o andamento e a auditoria da aprovação (sem nome)', async () => {
    const withAssets = await getCaptureWithAssets(db, seeded.workspaceId, captureId);
    expect(withAssets!.photos).toHaveLength(5);
    expect(withAssets!.photos[0]).toMatchObject({ pose: 'front', mimeType: 'image/jpeg', sha256: SHA('1') });
    expect(withAssets!.voices).toHaveLength(1);
    expect(withAssets!.voices[0]).toMatchObject({ take: 'opening', durationSeconds: 42.5, mimeType: 'audio/webm', sha256: SHA('a') });
    expect(await getCaptureWithAssets(db, otherWorkspaceId, captureId)).toBeNull();

    await saveGeneration(db, { workspaceId: seeded.workspaceId, captureId, status: 'generating', generation: generation(), expectedStatus: 'awaiting_generation', audit: { actorId: authorId, action: 'presenter_capture.generate', data: { simulado: false, visuais: 4 } } });
    const c = await getCapture(db, seeded.workspaceId, captureId);
    expect(c).toMatchObject({ status: 'generating', generation: { presenterKey: 'real-nanda-test', simulated: false } });
    // aprovar de novo a partir de um estado que já mudou é recusado
    await rejects(saveGeneration(db, { workspaceId: seeded.workspaceId, captureId, status: 'generating', generation: generation(), expectedStatus: 'awaiting_generation' }), 'CONFLICT');
    await rejects(saveGeneration(db, { workspaceId: otherWorkspaceId, captureId, status: 'generating', generation: generation() }), 'NOT_FOUND');
    const audit = await db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, captureId));
    const approval = audit.find((a) => a.action === 'presenter_capture.generate');
    expect(approval?.actorId).toBe(authorId);
    expect(JSON.stringify(approval?.data)).not.toMatch(/Fernanda|Nanda/);
  });

  it('com avatar ou voz num fornecedor, a exclusão é recusada antes de qualquer arquivo ser apagado', async () => {
    await saveGeneration(db, { workspaceId: seeded.workspaceId, captureId, status: 'ready', generation: generation({ heygen: { groupId: 'grp_1', cameras: [] }, elevenlabs: { voiceId: 'voz_clonada', voiceName: 'Nanda' }, published: true }) });
    await publish();
    await rejects(captureFiles(db, seeded.workspaceId, captureId), 'CONFLICT', /fornecedor/);
    await rejects(deleteCapture(db, { workspaceId: seeded.workspaceId, captureId, actorId: authorId }), 'CONFLICT', /fornecedor/);
    expect(await getCapture(db, seeded.workspaceId, captureId)).not.toBeNull();
    expect(await getTemplate(db, seeded.workspaceId, 'real-nanda-test')).not.toBeNull();
  });

  it('depois de apagar no fornecedor: instrutor e kit saem da biblioteca e a captura volta a aguardar geração', async () => {
    await rejects(clearGeneration(db, { workspaceId: otherWorkspaceId, captureId, actorId: authorId, providers: { heygen: true, elevenlabs: true } }), 'NOT_FOUND');
    expect(await clearGeneration(db, { workspaceId: seeded.workspaceId, captureId, actorId: authorId, providers: { heygen: true, elevenlabs: true } })).toEqual({ deletedTemplates: 2 });
    expect(await getTemplate(db, seeded.workspaceId, 'real-nanda-test')).toBeNull();
    expect(await getTemplate(db, seeded.workspaceId, 'estudio8-real-nanda-test')).toBeNull();
    expect(await getCapture(db, seeded.workspaceId, captureId)).toMatchObject({ status: 'awaiting_generation', generation: null });
    // os modelos de outros instrutores continuam lá
    expect(await getTemplate(db, seeded.workspaceId, 'instrutor-ficticio-test')).not.toBeNull();
    expect(await getTemplate(db, seeded.workspaceId, 'estudio8-ficticio-test')).not.toBeNull();
  });

  it('geração simulada não trava a exclusão, e os modelos criados dela saem junto', async () => {
    const simId = newCaptureId();
    await createCapture(db, input({ id: simId, name: 'Simulada', photos: input({ id: simId }).photos.map((p, i) => ({ ...p, sha256: SHA(String.fromCharCode(99 + i)) })) }));
    await saveGeneration(db, { workspaceId: seeded.workspaceId, captureId: simId, status: 'ready', generation: generation({ simulated: true, presenterKey: 'real-simulada-test', kitKey: 'estudio8-real-simulada-test', heygen: { groupId: 'sim_group_1', cameras: [] }, elevenlabs: { voiceId: 'sim_voice_1', voiceName: 'Simulada' }, published: true }) });
    await upsertTemplate(db, { workspaceId: seeded.workspaceId, createdBy: authorId, template: { kind: 'presenter', key: 'real-simulada-test', name: 'Simulada', data: { name: 'Simulada', role: 'Sua orientadora', pronoun: 'she', voice: { provider: 'elevenlabs', voiceId: 'sim_voice_1' }, realPerson: { captureId: simId } } } });
    await upsertTemplate(db, { workspaceId: seeded.workspaceId, createdBy: authorId, template: { kind: 'kit', key: 'estudio8-real-simulada-test', name: 'Estúdio 8 · Simulada', data: { studioKey: 'estudio-jovem-8', presenterKey: 'real-simulada-test' } } });
    expect(await captureFiles(db, seeded.workspaceId, simId)).toHaveLength(6);
    await deleteCapture(db, { workspaceId: seeded.workspaceId, captureId: simId, actorId: authorId });
    expect(await getTemplate(db, seeded.workspaceId, 'real-simulada-test')).toBeNull();
    expect(await getTemplate(db, seeded.workspaceId, 'estudio8-real-simulada-test')).toBeNull();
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
    expect(audits.map((a) => a.action).sort()).toEqual(['presenter_capture.create', 'presenter_capture.delete', 'presenter_capture.generate', 'presenter_capture.generation_delete']);
    const del = audits.find((a) => a.action === 'presenter_capture.delete')!;
    expect(del.actorId).toBe(adminId);
    expect(del.data).toMatchObject({ arquivos: 6, termo: '2026-11-22-rascunho-1' });
    expect(JSON.stringify(audits.map((a) => a.data))).not.toMatch(/Fernanda|Nanda/);

    await rejects(deleteCapture(db, { workspaceId: seeded.workspaceId, captureId, actorId: adminId }), 'NOT_FOUND');
  });
});

describe('três gravações de voz', () => {
  let captureId: string;

  it('grava as três na ordem, com a soma em voiceDurationSeconds', async () => {
    captureId = newCaptureId();
    const c = await createCapture(db, input({ id: captureId, name: 'Trio', voices: voices(captureId, [35.2, 41.3, 28.6]) }, 3));
    expect(c.voiceTakes.map((v) => [v.take, v.durationSeconds])).toEqual([['opening', 35.2], ['explaining', 41.3], ['asking', 28.6]]);
    expect(c.voiceDurationSeconds).toBeCloseTo(105.1, 5);
    expect(c.voiceAssetId).toBe(c.voiceTakes[0]!.assetId);
    expect((await listCaptures(db, seeded.workspaceId)).find((x) => x.id === captureId)!.voiceTakes).toHaveLength(3);

    const audio = (await db.select().from(s.assets).where(eq(s.assets.workspaceId, seeded.workspaceId))).filter((a) => a.metadata?.presenterCapture?.captureId === captureId && a.kind === 'audio');
    expect(audio.map((a) => a.metadata!.presenterCapture).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual(
      ['asking', 'explaining', 'opening'].map((take) => ({ captureId, role: 'voice', take })),
    );

    const withAssets = await getCaptureWithAssets(db, seeded.workspaceId, captureId);
    expect(withAssets!.voices.map((v) => [v.take, v.durationSeconds, v.storageKey.split('/').pop()])).toEqual([
      ['opening', 35.2, 'voz-1-opening.webm'],
      ['explaining', 41.3, 'voz-2-explaining.webm'],
      ['asking', 28.6, 'voz-3-asking.webm'],
    ]);
  });

  it('excluir apaga os assets de todas as gravações', async () => {
    const files = await captureFiles(db, seeded.workspaceId, captureId);
    expect(files).toHaveLength(6);
    expect(files.filter((f) => /\/voz-\d-/.test(f.storageKey))).toHaveLength(3);
    expect(await deleteCapture(db, { workspaceId: seeded.workspaceId, captureId, actorId: authorId })).toEqual({ deletedAssets: 6 });
    const left = await db.select().from(s.assets).where(eq(s.assets.workspaceId, seeded.workspaceId));
    expect(left.some((a) => a.metadata?.presenterCapture?.captureId === captureId)).toBe(false);
  });

  it('captura antiga (voice_takes nulo) é lida como uma gravação de abertura', async () => {
    const oldId = newCaptureId();
    const c = await createCapture(db, input({ id: oldId, name: 'Antiga', voices: voices(oldId, [37]) }, 3));
    await db.update(s.presenterCaptures).set({ voiceTakes: null }).where(eq(s.presenterCaptures.id, oldId));
    const read = await getCapture(db, seeded.workspaceId, oldId);
    expect(read!.voiceTakes).toEqual([{ assetId: c.voiceAssetId, take: 'opening', durationSeconds: 37 }]);
    expect(read!.voiceDurationSeconds).toBe(37);
    const withAssets = await getCaptureWithAssets(db, seeded.workspaceId, oldId);
    expect(withAssets!.voices).toHaveLength(1);
    expect(withAssets!.voices[0]).toMatchObject({ id: c.voiceAssetId, take: 'opening', durationSeconds: 37 });
    // a exclusão também acha a voz pela coluna antiga
    expect(await captureFiles(db, seeded.workspaceId, oldId)).toHaveLength(4);
    expect(await deleteCapture(db, { workspaceId: seeded.workspaceId, captureId: oldId, actorId: authorId })).toEqual({ deletedAssets: 4 });
  });
});

describe('retratos do avatar guardados na plataforma', () => {
  const gen = (portraitAssetIds: string[], over: Partial<s.PresenterCaptureGeneration> = {}): s.PresenterCaptureGeneration => ({
    approvedBy: authorId,
    approvedAt: '2026-11-22T15:00:00.000Z',
    simulated: false,
    studioKey: 'estudio-jovem-8',
    role: 'Sua orientadora',
    pronoun: 'she',
    presenterKey: 'real-retrato-test',
    kitKey: 'estudio8-real-retrato-test',
    photoAssetId: 'ast_x',
    heygen: { groupId: 'grp_r', cameras: [] },
    notes: [],
    published: true,
    portraitAssetIds,
    ...over,
  });
  /** um retrato como o servidor grava: asset de imagem comum (sem `presenterCapture`), na pasta da captura */
  const portrait = async (captureId: string, name: string) => {
    const id = newId('ast');
    await db.insert(s.assets).values({ id, workspaceId: seeded.workspaceId, kind: 'image', source: 'generated', mimeType: 'image/webp', sizeBytes: 10, storageProvider: 'local', storageKey: `${seeded.workspaceId}/presenter-captures/${captureId}/retrato-${name}.webp`, sha256: SHA(name[0]!) });
    return id;
  };
  const exists = async (ids: string[]) => (await db.select({ id: s.assets.id }).from(s.assets)).filter((a) => ids.includes(a.id)).length;

  it('apagar a geração apaga as linhas dos retratos (e só elas); os arquivos são listados antes', async () => {
    const captureId = newCaptureId();
    await createCapture(db, input({ id: captureId, name: 'Retrato' }, 3));
    const ids = [await portrait(captureId, 'cam_esq'), await portrait(captureId, 'cam_dir')];
    const outro = await portrait('pcap_outra', 'zzz');
    await saveGeneration(db, { workspaceId: seeded.workspaceId, captureId, status: 'ready', generation: gen(ids) });

    const files = await generationPortraitFiles(db, seeded.workspaceId, captureId);
    expect(files.map((f) => f.storageKey.split('/').pop()).sort()).toEqual(['retrato-cam_dir.webp', 'retrato-cam_esq.webp']);
    await rejects(generationPortraitFiles(db, otherWorkspaceId, captureId), 'NOT_FOUND');

    await clearGeneration(db, { workspaceId: seeded.workspaceId, captureId, actorId: authorId, providers: { heygen: true, elevenlabs: true } });
    expect(await exists(ids)).toBe(0);
    expect(await exists([outro])).toBe(1);
    // fotos e voz da captura continuam
    expect(await captureFiles(db, seeded.workspaceId, captureId)).toHaveLength(4);
    const audit = (await db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, captureId))).find((a) => a.action === 'presenter_capture.generation_delete');
    expect(audit!.data).toMatchObject({ retratos: 2 });
    await deleteCapture(db, { workspaceId: seeded.workspaceId, captureId, actorId: authorId });
  });

  it('apagar a captura (geração sem nada no fornecedor) lista e apaga os retratos junto com fotos e voz', async () => {
    const captureId = newCaptureId();
    await createCapture(db, input({ id: captureId, name: 'Retrato' }, 3));
    const ids = [await portrait(captureId, 'cam_34')];
    await saveGeneration(db, { workspaceId: seeded.workspaceId, captureId, status: 'ready', generation: gen(ids, { simulated: true, heygen: { groupId: 'sim_group_r', cameras: [] } }) });
    const files = await captureFiles(db, seeded.workspaceId, captureId);
    expect(files).toHaveLength(5);
    expect(files.some((f) => f.storageKey.endsWith('/retrato-cam_34.webp'))).toBe(true);
    expect(await deleteCapture(db, { workspaceId: seeded.workspaceId, captureId, actorId: authorId })).toEqual({ deletedAssets: 5 });
    expect(await exists(ids)).toBe(0);
  });

  it('retrato de outro workspace citado na geração não é apagado', async () => {
    const captureId = newCaptureId();
    await createCapture(db, input({ id: captureId, name: 'Retrato' }, 3));
    const alheio = newId('ast');
    await db.insert(s.assets).values({ id: alheio, workspaceId: otherWorkspaceId, kind: 'image', mimeType: 'image/webp', sizeBytes: 10, storageProvider: 'local', storageKey: 'outro/retrato.webp', sha256: SHA('9') });
    await saveGeneration(db, { workspaceId: seeded.workspaceId, captureId, status: 'ready', generation: gen([alheio]) });
    expect(await generationPortraitFiles(db, seeded.workspaceId, captureId)).toEqual([]);
    await clearGeneration(db, { workspaceId: seeded.workspaceId, captureId, actorId: authorId, providers: { heygen: true, elevenlabs: true } });
    expect(await exists([alheio])).toBe(1);
    await deleteCapture(db, { workspaceId: seeded.workspaceId, captureId, actorId: authorId });
  });
});
