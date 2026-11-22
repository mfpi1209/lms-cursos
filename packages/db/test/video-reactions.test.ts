import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { CourseDocumentSchema, richTextFromPlain } from '@lms/course-schema';
import { resetDatabase } from './setup';
import { DomainError, newId, schema as s, type Database } from '../src';
import { createCourse, getDraft, saveDraft } from '../src/repositories/authoring';
import { publishCourse } from '../src/repositories/publishing';
import { enrollStudent } from '../src/repositories/learning';
import { courseReactionSummary, listOwnReactions, setReaction } from '../src/repositories/video-reactions';
import type { SeedResult } from '../src/seed/seed';

/* "Joinha" nos vídeos contra o banco real: gravar, trocar, remover, unicidade, agregação e isolamento por workspace. */

let db: Database;
let close: () => Promise<void>;
let seeded: SeedResult;
let authorId: string;
let courseId: string;

const video = (assetId: string, sceneHash: string) => ({ assetId, kind: 'video', generatedFrom: { jobId: `job_${assetId}`, sceneHash, provider: 'heygen' } });
const docOf = (opts: { withV2: boolean; hashV1: string }) =>
  CourseDocumentSchema.parse({
    schemaVersion: 1,
    title: 'Curso com vídeo',
    modules: [
      {
        id: 'm1',
        title: 'Módulo',
        lessons: [
          {
            id: 'aula_1',
            title: 'Aula 1',
            graph: {
              schemaVersion: 1,
              startNodeId: 'v1',
              nodes: [
                { id: 'v1', type: 'content', title: 'Abertura', body: richTextFromPlain('Bem-vindo'), media: video('ast_v1', opts.hashV1) },
                ...(opts.withV2 ? [{ id: 'v2', type: 'content', title: 'Segunda', body: richTextFromPlain('Mais'), media: video('ast_v2', 'h2') }] : []),
                { id: 'txt', type: 'content', body: richTextFromPlain('Só texto') },
                { id: 'fim', type: 'end', summary: richTextFromPlain('Fim') },
              ],
              edges: opts.withV2
                ? [{ id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'txt' }, { id: 'e3', from: 'txt', to: 'fim' }]
                : [{ id: 'e1', from: 'v1', to: 'txt' }, { id: 'e3', from: 'txt', to: 'fim' }],
            },
          },
        ],
      },
    ],
  });

beforeAll(async () => {
  ({ db, close, seeded } = await resetDatabase());
  authorId = seeded.users['autor@demo.local']!;
  const course = await createCourse(db, { workspaceId: seeded.workspaceId, title: 'Curso com vídeo', createdBy: authorId, document: docOf({ withV2: true, hashV1: 'h1' }) });
  courseId = course.id;
  const draft = (await getDraft(db, courseId))!;
  await publishCourse(db, { courseId, userId: authorId, expectedRevision: draft.revision });
});
afterAll(async () => {
  await close();
});

let seq = 0;
async function student() {
  const id = newId('usr');
  await db.insert(s.user).values({ id, name: `Aluno ${seq}`, email: `joinha-${Date.now().toString(36)}-${seq++}@demo.local`, emailVerified: true });
  await db.insert(s.workspaceMemberships).values({ workspaceId: seeded.workspaceId, userId: id, role: 'student' });
  const { enrollment } = await enrollStudent(db, { courseId, userId: id, createdBy: authorId });
  return { userId: id, enrollmentId: enrollment.id };
}

const rowsOf = (userId: string) => db.select().from(s.videoReactions).where(and(eq(s.videoReactions.userId, userId), eq(s.videoReactions.courseId, courseId)));

describe('joinha nos vídeos (banco real)', () => {
  it('grava, troca e remove a opinião de uma cena; guarda versão e hash da gravação', async () => {
    const a = await student();
    await setReaction(db, { ...a, lessonId: 'aula_1', nodeId: 'v1', value: 'up' });
    let rows = await rowsOf(a.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ value: 'up', lessonId: 'aula_1', nodeId: 'v1', sceneHash: 'h1', workspaceId: seeded.workspaceId, enrollmentId: a.enrollmentId });
    await setReaction(db, { ...a, lessonId: 'aula_1', nodeId: 'v1', value: 'down' });
    rows = await rowsOf(a.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.value).toBe('down');
    expect(await listOwnReactions(db, a)).toEqual([{ lessonId: 'aula_1', nodeId: 'v1', value: 'down' }]);
    await setReaction(db, { ...a, lessonId: 'aula_1', nodeId: 'v1', value: null });
    expect(await rowsOf(a.userId)).toHaveLength(0);
    // remover de novo não quebra
    await expect(setReaction(db, { ...a, lessonId: 'aula_1', nodeId: 'v1', value: null })).resolves.toMatchObject({ value: null });
  });

  it('uma por pessoa por cena: o banco recusa uma segunda linha para a mesma cena', async () => {
    const a = await student();
    await setReaction(db, { ...a, lessonId: 'aula_1', nodeId: 'v1', value: 'up' });
    const [row] = await rowsOf(a.userId);
    await expect(db.insert(s.videoReactions).values({ ...row!, id: newId('vre'), value: 'down' })).rejects.toThrow();
  });

  it('recusa matrícula de outra pessoa, cancelada, aula ou cena inexistentes e cena sem vídeo', async () => {
    const a = await student();
    const b = await student();
    await expect(setReaction(db, { enrollmentId: a.enrollmentId, userId: b.userId, lessonId: 'aula_1', nodeId: 'v1', value: 'up' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(listOwnReactions(db, { enrollmentId: a.enrollmentId, userId: b.userId })).rejects.toBeInstanceOf(DomainError);
    await expect(setReaction(db, { ...a, lessonId: 'aula_x', nodeId: 'v1', value: 'up' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setReaction(db, { ...a, lessonId: 'aula_1', nodeId: 'nao_existe', value: 'up' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setReaction(db, { ...a, lessonId: 'aula_1', nodeId: 'txt', value: 'up' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await db.update(s.enrollments).set({ status: 'canceled' }).where(eq(s.enrollments.id, a.enrollmentId));
    await expect(setReaction(db, { ...a, lessonId: 'aula_1', nodeId: 'v1', value: 'up' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await rowsOf(a.userId)).toHaveLength(0);
  });

  it('agrega por cena e gravação, conta pessoas, separa cenas que saíram do curso e não lê de outro workspace', async () => {
    // limpa o que os testes anteriores deixaram neste curso
    await db.delete(s.videoReactions).where(eq(s.videoReactions.courseId, courseId));
    const people = await Promise.all(Array.from({ length: 4 }, () => student()));
    await setReaction(db, { ...people[0]!, lessonId: 'aula_1', nodeId: 'v1', value: 'up' });
    await setReaction(db, { ...people[1]!, lessonId: 'aula_1', nodeId: 'v1', value: 'down' });
    await setReaction(db, { ...people[0]!, lessonId: 'aula_1', nodeId: 'v2', value: 'down' });
    await setReaction(db, { ...people[2]!, lessonId: 'aula_1', nodeId: 'v2', value: 'down' });

    // versão 2: a cena v1 é regravada (hash novo) e a v2 sai do curso
    const draft = (await getDraft(db, courseId))!;
    await saveDraft(db, { courseId, document: docOf({ withV2: false, hashV1: 'h1b' }), expectedRevision: draft.revision, userId: authorId });
    await publishCourse(db, { courseId, userId: authorId, expectedRevision: draft.revision + 1 });
    const late = await student(); // matriculado na versão 2
    await setReaction(db, { ...late, lessonId: 'aula_1', nodeId: 'v1', value: 'up' });
    // quem estava na versão 1 ainda pode marcar a v2 (existe na versão da matrícula dele)
    await setReaction(db, { ...people[3]!, lessonId: 'aula_1', nodeId: 'v2', value: 'up' });

    const sum = await courseReactionSummary(db, { workspaceId: seeded.workspaceId, courseId, liveScenes: [{ lessonId: 'aula_1', nodeId: 'v1' }] });
    const byKey = Object.fromEntries(sum.scenes.map((r) => [`${r.nodeId}:${r.sceneHash}`, { up: r.up, down: r.down }]));
    expect(byKey).toEqual({ 'v1:h1': { up: 1, down: 1 }, 'v1:h1b': { up: 1, down: 0 }, 'v2:h2': { up: 1, down: 2 } });
    expect(sum.reactors).toBe(5);
    expect(sum.removedReactors).toBe(3);
    // nada de identificação na resposta
    expect(JSON.stringify(sum)).not.toContain(people[0]!.userId);

    const other = await courseReactionSummary(db, { workspaceId: 'wsp_outro', courseId });
    expect(other).toEqual({ scenes: [], reactors: 0, removedReactors: 0 });
  });

  it('apagar a matrícula leva as opiniões junto', async () => {
    const a = await student();
    await setReaction(db, { ...a, lessonId: 'aula_1', nodeId: 'v1', value: 'up' });
    await db.delete(s.enrollments).where(eq(s.enrollments.id, a.enrollmentId));
    expect(await rowsOf(a.userId)).toHaveLength(0);
  });
});
