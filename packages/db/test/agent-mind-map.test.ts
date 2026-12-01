import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lessonPlainText, mindMapOf, richTextFromPlain, type CourseDocument } from '@lms/course-schema';
import { resetDatabase } from './setup';
import type { Database } from '../src';
import { getDraft, saveDraft } from '../src/repositories/authoring';
import { AGENT_TASKS, applyProposal, createProposal, createRun, findOpenRun, proposalSummary } from '../src/repositories/agent';
import type { SeedResult } from '../src/seed/seed';

let db: Database;
let close: () => Promise<void>;
let seeded: SeedResult;

beforeAll(async () => {
  ({ db, close, seeded } = await resetDatabase());
});
afterAll(async () => {
  await close();
});

async function proposeIdeas(lessons: Array<{ lessonId: string; ideas: string[] }>) {
  const courseId = seeded.courseId;
  const draft = (await getDraft(db, courseId))!;
  const run = await createRun(db, { workspaceId: seeded.workspaceId, courseId, task: 'mind_map', lessonId: null, provider: 'fake', model: 'fake', instructionsVersion: 'x', input: {}, createdBy: seeded.users['autor@demo.local']! });
  const payload = { lessons };
  const proposal = await createProposal(db, { runId: run.id, courseId, kind: 'mind_map', baseRevision: draft.revision, payload, rationale: '', summary: proposalSummary('mind_map', payload) });
  return { run, proposal, draft };
}

describe('mind_map (ideias-chave do mapa mental)', () => {
  it('o enum aceita a tarefa e a execução aberta do curso é encontrada', async () => {
    expect(AGENT_TASKS).toContain('mind_map');
    const { run } = await proposeIdeas([{ lessonId: 'x', ideas: ['a', 'b'] }]);
    expect((await findOpenRun(db, seeded.courseId, 'mind_map'))?.id).toBe(run.id);
  });

  it('aplicar grava extras.mindMap e não mexe nas aulas', async () => {
    const draft0 = (await getDraft(db, seeded.courseId))!;
    const lessons = draft0.document.modules.flatMap((m) => m.lessons);
    const { proposal, draft } = await proposeIdeas([
      { lessonId: lessons[0]!.id, ideas: ['Primeira ideia da aula', 'Segunda ideia da aula'] },
      { lessonId: 'aula_que_nao_existe', ideas: ['a', 'b'] },
    ]);
    expect(proposal.summary).toEqual({ lessons: 2, ideas: 4 });
    const r = await applyProposal(db, { proposalId: proposal.id, userId: seeded.users['autor@demo.local']!, expectedRevision: draft.revision });
    const after = (await getDraft(db, seeded.courseId))!;
    expect(r.revision).toBe(after.revision);
    expect(after.document.extras?.mindMap?.lessons).toEqual([{ lessonId: lessons[0]!.id, ideas: ['Primeira ideia da aula', 'Segunda ideia da aula'] }]);
    expect(JSON.stringify(after.document.modules)).toBe(JSON.stringify(draft.document.modules));
    const map = mindMapOf(after.document);
    expect(map.children[0]!.children[0]!.children.map((c) => c.label)).toEqual(['Primeira ideia da aula', 'Segunda ideia da aula']);
  });

  it('texto da aula mudou depois da proposta: conflito, e com force aplica', async () => {
    const draft0 = (await getDraft(db, seeded.courseId))!;
    const lesson = draft0.document.modules.flatMap((m) => m.lessons).find((l) => l.graph.nodes.some((n) => n.type === 'content'))!;
    const { proposal, draft } = await proposeIdeas([{ lessonId: lesson.id, ideas: ['Ideia nova um', 'Ideia nova dois'] }]);
    // o autor edita o texto da aula depois do pedido
    const edited = structuredClone(draft.document) as CourseDocument;
    const l = edited.modules.flatMap((m) => m.lessons).find((x) => x.id === lesson.id)!;
    const node = l.graph.nodes.find((n) => n.type === 'content') as { body: unknown; narration?: string };
    node.body = richTextFromPlain('Texto reescrito pelo autor.');
    delete node.narration;
    const saved = await saveDraft(db, { courseId: seeded.courseId, document: edited, expectedRevision: draft.revision, userId: seeded.users['autor@demo.local']! });
    expect(lessonPlainText(l)).toContain('Texto reescrito pelo autor.');
    await expect(applyProposal(db, { proposalId: proposal.id, userId: seeded.users['autor@demo.local']!, expectedRevision: saved.revision })).rejects.toMatchObject({ code: 'CONFLICT', details: { conflict: true, changedLessonIds: [lesson.id] } });
    const r = await applyProposal(db, { proposalId: proposal.id, userId: seeded.users['autor@demo.local']!, expectedRevision: saved.revision, force: true });
    const after = (await getDraft(db, seeded.courseId))!;
    expect(r.revision).toBe(after.revision);
    expect(after.document.extras?.mindMap?.lessons).toEqual([{ lessonId: lesson.id, ideas: ['Ideia nova um', 'Ideia nova dois'] }]);
  });
});
