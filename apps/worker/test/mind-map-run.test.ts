import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIND_MAP_IDEA_MAX_CHARS, mindMapOf } from '@lms/course-schema';
import { assertDisposableDatabaseUrl, createDb, runMigrations, seed, authoring, agent, type Database } from '@lms/db';
import { processAgentRun } from '../src/agent';

const TEST_URL = process.env.TEST_DATABASE_URL ?? 'postgres://localhost:5432/lms_cursos_test';
let db: Database;
let close: () => Promise<void>;
let userId: string;
let workspaceId: string;
let courseId: string;

beforeAll(async () => {
  assertDisposableDatabaseUrl(TEST_URL);
  process.env.DATABASE_URL = TEST_URL;
  process.env.AI_PROVIDER = 'fake';
  delete process.env.ALLOW_PAID_PROVIDERS;
  const conn = createDb(TEST_URL, { max: 4 });
  await conn.sql`drop schema public cascade`;
  await conn.sql`drop schema if exists drizzle cascade`;
  await conn.sql`create schema public`;
  await runMigrations(TEST_URL);
  const seeded = await seed(conn.db);
  db = conn.db;
  close = conn.close;
  userId = seeded.users['autor@demo.local']!;
  workspaceId = seeded.workspaceId;
  courseId = seeded.courseId;
});
afterAll(async () => {
  await close();
});

describe('tarefa mind_map no worker (modelo de demonstração, banco real)', () => {
  it('gera a proposta com as ideias de cada aula e aplicar grava no rascunho', async () => {
    const draft = (await authoring.getDraft(db, courseId))!;
    const lessonIds = draft.document.modules.flatMap((m) => m.lessons.filter((l) => !agent.isPlaceholderGraph(l.graph)).map((l) => l.id));
    expect(lessonIds.length).toBeGreaterThan(0);
    const run = await agent.createRun(db, { workspaceId, courseId, task: 'mind_map', lessonId: null, provider: 'fake', model: 'fake-deterministic', instructionsVersion: 'pending', input: { instruction: null }, createdBy: userId });
    await processAgentRun(run.id);
    const done = (await agent.getRun(db, run.id))!;
    expect(done.error).toBeNull();
    expect(done.status).toBe('succeeded');
    expect(done.instructionsVersion).toMatch(/^mind_map@/);
    const proposal = (await agent.getProposal(db, done.proposalId!))!;
    expect(proposal.kind).toBe('mind_map');
    const payload = proposal.payload as { lessons: Array<{ lessonId: string; ideas: string[] }> };
    expect(payload.lessons.map((l) => l.lessonId)).toEqual(lessonIds.filter((id) => payload.lessons.some((l) => l.lessonId === id)));
    for (const l of payload.lessons) {
      expect(l.ideas.length).toBeGreaterThanOrEqual(2);
      expect(l.ideas.every((i) => i.length <= MIND_MAP_IDEA_MAX_CHARS)).toBe(true);
    }
    // nada muda no curso até aplicar
    expect((await authoring.getDraft(db, courseId))!.revision).toBe(draft.revision);
    await agent.applyProposal(db, { proposalId: proposal.id, userId, expectedRevision: draft.revision });
    const after = (await authoring.getDraft(db, courseId))!;
    expect(after.document.extras?.mindMap?.lessons).toEqual(payload.lessons);
    const map = mindMapOf(after.document);
    expect(map.children.flatMap((m) => m.children).some((a) => a.children.length >= 2)).toBe(true);
  });

  it('um novo pedido substitui a proposta anterior pendente', async () => {
    const first = await agent.createRun(db, { workspaceId, courseId, task: 'mind_map', lessonId: null, provider: 'fake', model: 'fake-deterministic', instructionsVersion: 'pending', input: {}, createdBy: userId });
    await processAgentRun(first.id);
    const p1 = (await agent.getRun(db, first.id))!.proposalId!;
    const second = await agent.createRun(db, { workspaceId, courseId, task: 'mind_map', lessonId: null, provider: 'fake', model: 'fake-deterministic', instructionsVersion: 'pending', input: {}, createdBy: userId });
    await processAgentRun(second.id);
    expect((await agent.getProposal(db, p1))!.status).toBe('rejected');
    expect((await agent.latestOpenProposal(db, courseId, 'mind_map'))!.id).toBe((await agent.getRun(db, second.id))!.proposalId);
  });
});
