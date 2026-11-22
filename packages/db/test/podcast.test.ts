import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { isPodcastScriptApproved, keepServerPodcastFields, podcastAudioState, podcastScriptHash, type PodcastLine } from '@lms/course-schema';
import { resetDatabase } from './setup';
import * as s from '../src/schema';
import type { Database } from '../src';
import { approvePodcastScript, getDraft, saveDraft, setPodcastAudio } from '../src/repositories/authoring';
import { AGENT_TASKS, applyProposal, createProposal, createRun, proposalSummary } from '../src/repositories/agent';
import { mediaSpendSince } from '../src/repositories/media';
import { cancelPodcastJob, claimPodcastJob, createPodcastJob, failPodcastJob, finishPodcastJob, getPodcastJob, latestPodcastJob, patchPodcastJobPart, podcastSpendSince, publicPodcastJob, resumePodcastJob, reusablePodcastParts, sweepStalePodcastJobs, type CreatePodcastJobInput } from '../src/repositories/podcast';
import type { SeedResult } from '../src/seed/seed';

let db: Database;
let close: () => Promise<void>;
let seeded: SeedResult;
let userId: string;

beforeAll(async () => {
  ({ db, close, seeded } = await resetDatabase());
  userId = seeded.users['autor@demo.local']!;
});
afterAll(async () => {
  await close();
});

const lines = (): PodcastLine[] => [
  { id: 'f1', quem: 'B', tipo: 'gancho', aulaId: null, texto: 'Tá, mas por onde eu começo?' },
  { id: 'f2', quem: 'A', tipo: 'ensinamento', aulaId: null, texto: 'Pelo que a aula mostrou: um passo de cada vez.' },
  { id: 'f3', quem: 'B', tipo: 'exemplo_novo', aulaId: null, texto: 'Tipo meu primo, que fez assim no primeiro emprego.' },
];

function jobInput(over: Partial<CreatePodcastJobInput> = {}): CreatePodcastJobInput {
  const l = lines();
  return {
    workspaceId: seeded.workspaceId, courseId: seeded.courseId, scriptHash: podcastScriptHash(l),
    input: { scriptHash: podcastScriptHash(l), modelId: 'eleven_v4', outputFormat: 'mp3_44100_128', voices: { A: 'va', B: 'vb' }, lines: l.map((x) => ({ id: x.id, quem: x.quem, texto: x.texto })), estimatedSeconds: 10 },
    parts: [
      { index: 0, key: 'k0', chars: 50, falaIds: ['f1', 'f2'], inputs: [] },
      { index: 1, key: 'k1', chars: 40, falaIds: ['f3'], inputs: [] },
    ],
    totalChars: 90, chargedChars: 90, costEstimatedUsd: 0.5, creditsEstimated: 36, simulated: false, approvedBy: userId,
    ...over,
  };
}

describe('podcast_script: proposta, revisão e aprovação no rascunho', () => {
  it('o enum aceita a tarefa e aplicar leva o roteiro para a revisão, sem aprovação, sem mexer nas aulas', async () => {
    expect(AGENT_TASKS).toContain('podcast_script');
    const draft = (await getDraft(db, seeded.courseId))!;
    const run = await createRun(db, { workspaceId: seeded.workspaceId, courseId: seeded.courseId, task: 'podcast_script', lessonId: null, provider: 'fake', model: 'fake', instructionsVersion: 'x', input: {}, createdBy: userId });
    const payload = { script: { titulo: 'Conversa', length: 'curto' as const, blocos: [], lines: lines(), warnings: [{ falaId: 'f2', tipo: 'forma', explicacao: 'x', origem: 'conferencia' as const }], generatedAt: new Date().toISOString() } };
    const summary = proposalSummary('podcast_script', payload);
    expect(summary).toMatchObject({ lines: 3, newExamples: 1, warnings: 1 });
    const proposal = await createProposal(db, { runId: run.id, courseId: seeded.courseId, kind: 'podcast_script', baseRevision: draft.revision, payload, rationale: '', summary });
    await applyProposal(db, { proposalId: proposal.id, userId, expectedRevision: draft.revision });
    const after = (await getDraft(db, seeded.courseId))!;
    expect(after.document.extras?.podcast?.script?.lines).toEqual(lines());
    expect(after.document.extras?.podcast?.script?.approval).toBeUndefined();
    expect(after.document.extras?.podcast?.options.enabled).toBe(false);
    expect(JSON.stringify(after.document.modules)).toBe(JSON.stringify(draft.document.modules));
  });

  it('aprovar grava quem e quando; revisão velha é recusada; o autosave não forja nem apaga a aprovação', async () => {
    const draft = (await getDraft(db, seeded.courseId))!;
    await expect(approvePodcastScript(db, { courseId: seeded.courseId, expectedRevision: draft.revision - 1, userId })).rejects.toThrow(/mudou/);
    const r = await approvePodcastScript(db, { courseId: seeded.courseId, expectedRevision: draft.revision, userId, userName: 'Autora' });
    expect(r.approval).toMatchObject({ by: userId, byName: 'Autora' });
    const after = (await getDraft(db, seeded.courseId))!;
    expect(isPodcastScriptApproved(after.document.extras?.podcast?.script)).toBe(true);
    // o navegador manda o documento sem a aprovação: a rota preserva a do servidor
    const sent = structuredClone(after.document);
    delete sent.extras!.podcast!.script!.approval;
    const kept = keepServerPodcastFields(sent, after.document);
    await saveDraft(db, { courseId: seeded.courseId, document: kept, expectedRevision: after.revision, userId });
    expect(isPodcastScriptApproved((await getDraft(db, seeded.courseId))!.document.extras?.podcast?.script)).toBe(true);
  });

  it('o áudio gravado entra no rascunho e fica desatualizado quando uma fala muda', async () => {
    const l = lines();
    await setPodcastAudio(db, { courseId: seeded.courseId, userId, audio: { assetId: 'ast_x', scriptHash: podcastScriptHash(l), durationSeconds: 9, simulated: true, jobId: 'pod_x', recordedAt: new Date().toISOString(), voices: { A: 'va', B: 'vb' }, model: 'eleven_v4', parts: [{ falaIds: ['f1', 'f2', 'f3'], chars: 120 }] } });
    const d = (await getDraft(db, seeded.courseId))!;
    expect(podcastAudioState(d.document.extras?.podcast)).toBe('current');
    const edited = structuredClone(d.document);
    edited.extras!.podcast!.script!.lines[0]!.texto = 'Outra pergunta?';
    await saveDraft(db, { courseId: seeded.courseId, document: keepServerPodcastFields(edited, d.document), expectedRevision: d.revision, userId });
    const after = (await getDraft(db, seeded.courseId))!;
    expect(after.document.extras?.podcast?.audio?.assetId).toBe('ast_x');
    expect(podcastAudioState(after.document.extras?.podcast)).toBe('stale');
  });
});

describe('gravações do podcast (course_podcast_jobs)', () => {
  it('cria com aviso ao worker; só uma aberta por curso', async () => {
    const job = await createPodcastJob(db, jobInput());
    expect(job.status).toBe('queued');
    const events = await db.select().from(s.outboxEvents).where(eq(s.outboxEvents.type, 'podcast_job.queued'));
    expect(events.some((e) => (e.payload as { jobId?: string }).jobId === job.id)).toBe(true);
    await expect(createPodcastJob(db, jobInput())).rejects.toThrow(/em andamento/);
    expect((await latestPodcastJob(db, seeded.courseId))!.id).toBe(job.id);
  });

  it('cada parte é gravada no índice certo; partes guardadas viram reaproveitáveis no workspace', async () => {
    const job = (await latestPodcastJob(db, seeded.courseId))!;
    const claimed = await claimPodcastJob(db, job.id);
    expect(claimed?.status).toBe('running');
    expect(claimed?.attempts).toBe(1);
    expect(await claimPodcastJob(db, job.id)).toBeNull();
    await patchPodcastJobPart(db, job.id, 1, { assetId: 'ast_p1', characterCost: 16, requestId: 'req' });
    const got = (await getPodcastJob(db, job.id))!;
    expect(got.parts[1]).toMatchObject({ index: 1, key: 'k1', assetId: 'ast_p1', characterCost: 16 });
    expect(got.parts[0]!.assetId).toBeUndefined();
    const reuse = await reusablePodcastParts(db, { workspaceId: seeded.workspaceId, keys: ['k0', 'k1'], simulated: false });
    expect([...reuse.entries()]).toEqual([['k1', { assetId: 'ast_p1', jobId: job.id }]]);
    expect((await reusablePodcastParts(db, { workspaceId: seeded.workspaceId, keys: ['k1'], simulated: true })).size).toBe(0);
    expect((await reusablePodcastParts(db, { workspaceId: seeded.workspaceId, keys: ['k1'], simulated: false, excludeJobId: job.id })).size).toBe(0);
  });

  it('falha retomável volta à fila; falha depois de cobrança sem áudio guardado não é retomável', async () => {
    const job = (await latestPodcastJob(db, seeded.courseId))!;
    await failPodcastJob(db, job.id, 'storage fora do ar', { resumable: true });
    expect(publicPodcastJob((await getPodcastJob(db, job.id))!).resumable).toBe(true);
    const resumed = await resumePodcastJob(db, job.id);
    expect(resumed.status).toBe('queued');
    expect(resumed.parts[1]!.assetId).toBe('ast_p1');
    await claimPodcastJob(db, job.id);
    await failPodcastJob(db, job.id, 'pago e não guardado', { resumable: false });
    await expect(resumePodcastJob(db, job.id)).rejects.toThrow(/não pode ser retomada/);
  });

  it('cancelar fecha a gravação aberta; gravação parada vira falha retomável', async () => {
    const job = await createPodcastJob(db, jobInput());
    expect((await cancelPodcastJob(db, job.id))?.status).toBe('canceled');
    expect(await cancelPodcastJob(db, job.id)).toBeNull();
    const again = await resumePodcastJob(db, job.id);
    await claimPodcastJob(db, again.id);
    await db.update(s.coursePodcastJobs).set({ updatedAt: new Date(Date.now() - 60 * 60 * 1000) }).where(eq(s.coursePodcastJobs.id, job.id));
    const swept = await sweepStalePodcastJobs(db, 20 * 60 * 1000);
    expect(swept.map((r) => r.id)).toContain(job.id);
    const after = (await getPodcastJob(db, job.id))!;
    expect(after.status).toBe('failed');
    expect(after.resumable).toBe(1);
  });

  it('o gasto do podcast entra no teto de 24 h de mídia (real; simulado e cancelado não contam)', async () => {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const before = await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since });
    const podBefore = await podcastSpendSince(db, { workspaceId: seeded.workspaceId, since });
    const job = await createPodcastJob(db, jobInput({ costEstimatedUsd: 1.25 }));
    await claimPodcastJob(db, job.id);
    const open = await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since });
    expect(open.committedUsd).toBeCloseTo(before.committedUsd + 1.25, 5);
    await finishPodcastJob(db, job.id, { outputAssetId: (await db.select().from(s.assets).limit(1))[0]?.id ?? (await mkAsset()), durationSeconds: 10, costActualUsd: 0.4, creditsActual: 36 });
    const done = await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since });
    expect(done.committedUsd).toBeCloseTo(before.committedUsd + 0.4, 5);
    expect((await podcastSpendSince(db, { workspaceId: seeded.workspaceId, since })).items).toBe(podBefore.items + 1);
    const sim = await createPodcastJob(db, jobInput({ simulated: true, costEstimatedUsd: 9 }));
    expect((await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since })).committedUsd).toBeCloseTo(done.committedUsd, 5);
    await cancelPodcastJob(db, sim.id);
  });
});

async function mkAsset(): Promise<string> {
  const [a] = await db.insert(s.assets).values({ id: `ast_${Date.now()}`, workspaceId: seeded.workspaceId, kind: 'audio', mimeType: 'audio/mpeg', sizeBytes: 1, storageProvider: 'local', storageKey: 'x', sha256: 'x', createdBy: userId }).returning();
  return a!.id;
}
