import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { resetDatabase } from './setup';
import * as s from '../src/schema';
import type { Database } from '../src';
import { newId } from '../src/ids';
import { mediaSpendSince } from '../src/repositories/media';
import {
  advancePodcastVideoPhase,
  approvePodcastVideoStage,
  awaitPodcastVideoApproval,
  cancelPodcastVideoJob,
  claimPodcastVideoJob,
  createPodcastVideoJob,
  failPodcastVideoJob,
  finishPodcastVideoJob,
  getPodcastVideoJob,
  listGeneratingPodcastVideoJobs,
  listQueuedPodcastVideoJobs,
  patchPodcastVideoPart,
  patchPodcastVideoState,
  patchPodcastVideoTake,
  patchPodcastVideoWideClip,
  podcastVideoSpendSince,
  publicPodcastVideoJob,
  requestPodcastVideoEdit,
  resumePodcastVideoJob,
  reusablePodcastVideoClips,
  reusablePodcastVideoParts,
  setPodcastVideoPhase,
  sweepStalePodcastVideoJobs,
  type CreatePodcastVideoJobInput,
} from '../src/repositories/podcast-video';
import type { PodcastVideoQuoteSnapshot, PodcastVideoTake } from '../src/schema/podcast-video';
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

/** Curso novo no workspace do seed (cada teste usa o seu: uma produção aberta por curso). */
async function newCourse(): Promise<string> {
  const id = newId('crs');
  await db.insert(s.courses).values({ id, workspaceId: seeded.workspaceId, slug: `pv-${id}`, title: 'Curso do podcast em vídeo', createdBy: userId });
  return id;
}

function jobInput(courseId: string, over: Partial<CreatePodcastVideoJobInput> = {}): CreatePodcastVideoJobInput {
  const lines = [
    { id: 'f1', quem: 'B' as const, texto: 'Tá, mas por onde eu começo?' },
    { id: 'f2', quem: 'A' as const, texto: 'Pelo que a aula mostrou: um passo de cada vez.' },
  ];
  const presenter = (name: string, lookId: string, voiceId: string) => ({ templateKey: `t_${name}`, name, pronoun: 'she' as const, voiceId, lookId, real: false });
  return {
    workspaceId: seeded.workspaceId, courseId, scriptHash: 'hash1',
    input: {
      scriptHash: 'hash1', titulo: 'Conversa', pergunta: 'Sem experiência, eu tenho chance?', lines, modelId: 'eleven_v4', outputFormat: 'mp3_44100_128',
      presenters: { A: presenter('Ana', 'look_a', 'va'), B: presenter('Bia', 'look_b', 'vb') },
      method: 'clips', wide: 'split', options: { reactions: true, aiNotice: true, titleCard: true, resolution: '720p' }, seed: 1, estimatedSeconds: 10, rehearsal: false,
    },
    parts: [
      { index: 0, key: 'pk0', chars: 30, falaIds: ['f1'], inputs: [{ text: lines[0]!.texto, voice_id: 'vb', falaIds: ['f1'] }] },
      { index: 1, key: 'pk1', chars: 45, falaIds: ['f2'], inputs: [{ text: lines[1]!.texto, voice_id: 'va', falaIds: ['f2'] }] },
    ],
    totalChars: 75, chargedChars: 75, costEstimatedUsd: 0.5, simulated: false, approvedBy: userId,
    ...over,
  };
}

const quote = (totalUsd: number): PodcastVideoQuoteSnapshot => ({ takeSeconds: 60, wideBankSeconds: 0, videoUsd: totalUsd, wideUsd: 0, totalUsd, computedAt: new Date().toISOString() });
const take = (id: string, presenter: 'A' | 'B', from: number, to: number, key: string): PodcastVideoTake => ({ id, presenter, from, to, key, status: 'planned', retake: 0 });

/** Produção já na espera da segunda aprovação (áudio gravado, plano e orçamento prontos). */
async function awaitingJob(courseId: string, usd = 1.5, over: Partial<CreatePodcastVideoJobInput> = {}) {
  const job = await createPodcastVideoJob(db, jobInput(courseId, over));
  await claimPodcastVideoJob(db, job.id);
  await patchPodcastVideoState(db, job.id, { audio: { masterAssetId: 'ast_master', durationSeconds: 20, turns: [] }, takes: [take('A-000', 'A', 0, 10, 'tk_a'), take('B-000', 'B', 8, 20, 'tk_b')] });
  await awaitPodcastVideoApproval(db, job.id, { videoQuote: quote(usd), costActualUsd: 0.02, creditsActual: 30, durationSeconds: 20 });
  return (await getPodcastVideoJob(db, job.id))!;
}

async function mkAsset(): Promise<string> {
  const [a] = await db.insert(s.assets).values({ id: newId('ast'), workspaceId: seeded.workspaceId, kind: 'video', mimeType: 'video/mp4', sizeBytes: 1, storageProvider: 'local', storageKey: 'x', sha256: 'x', createdBy: userId }).returning();
  return a!.id;
}

describe('produções do podcast em vídeo (course_podcast_video_jobs)', () => {
  it('cria com aviso ao worker; uma aberta por curso, inclusive esperando a segunda aprovação', async () => {
    const courseId = await newCourse();
    const job = await createPodcastVideoJob(db, jobInput(courseId));
    expect(job.status).toBe('queued');
    expect(job.stage).toBe('audio');
    const events = await db.select().from(s.outboxEvents).where(eq(s.outboxEvents.type, 'podcast_video_job.queued'));
    expect(events.some((e) => (e.payload as { jobId?: string; stage?: string }).jobId === job.id && (e.payload as { stage?: string }).stage === 'audio')).toBe(true);
    await expect(createPodcastVideoJob(db, jobInput(courseId))).rejects.toThrow(/em andamento/);
    expect((await listQueuedPodcastVideoJobs(db, 50)).map((j) => j.id)).toContain(job.id);

    const claimed = await claimPodcastVideoJob(db, job.id);
    expect(claimed).toMatchObject({ status: 'running', phase: 'recording', attempts: 1 });
    expect(await claimPodcastVideoJob(db, job.id)).toBeNull();
    await awaitPodcastVideoApproval(db, job.id, { videoQuote: quote(1), costActualUsd: 0.01, creditsActual: null, durationSeconds: 12 });
    const waiting = (await getPodcastVideoJob(db, job.id))!;
    expect(waiting).toMatchObject({ status: 'awaiting_approval', phase: 'review', attempts: 0, costActualUsd: 0.01 });
    // esperando a aprovação ainda ocupa a vaga do curso
    await expect(createPodcastVideoJob(db, jobInput(courseId))).rejects.toThrow(/em andamento/);
    await cancelPodcastVideoJob(db, job.id);
    // depois de fechada, outra pode ser criada
    const other = await createPodcastVideoJob(db, jobInput(courseId));
    await cancelPodcastVideoJob(db, other.id);
  });

  it('merges atômicos: parte, estado, tomada e clipe da dupla no índice certo, sem perder o que já estava', async () => {
    const courseId = await newCourse();
    const job = await createPodcastVideoJob(db, jobInput(courseId));
    await claimPodcastVideoJob(db, job.id);
    await patchPodcastVideoPart(db, job.id, 1, { rawAssetId: 'ast_raw1', characterCost: 18, requestId: 'req1' });
    await patchPodcastVideoPart(db, job.id, 1, { assetId: 'ast_p1', segments: [{ voiceId: 'va', start: 0, end: 2, inputIndex: 0 }] });
    let got = (await getPodcastVideoJob(db, job.id))!;
    expect(got.parts[1]).toMatchObject({ index: 1, key: 'pk1', rawAssetId: 'ast_raw1', assetId: 'ast_p1', characterCost: 18, requestId: 'req1' });
    expect(got.parts[0]!.assetId).toBeUndefined();
    await expect(patchPodcastVideoPart(db, job.id, -1, {})).rejects.toThrow(/inválido/);

    await patchPodcastVideoState(db, job.id, { audio: { masterAssetId: 'ast_m', durationSeconds: 30, turns: [] }, takes: [take('A-000', 'A', 0, 10, 'tk1'), take('B-000', 'B', 5, 15, 'tk2')], wideClips: [{ key: 'wk1', seconds: 10, status: 'planned' }] });
    await patchPodcastVideoState(db, job.id, { previewAssetId: 'ast_prev' });
    // duas tomadas anotadas ao mesmo tempo: nenhuma sobrescreve a outra
    await Promise.all([
      patchPodcastVideoTake(db, job.id, 0, { videoId: 'vid_a', status: 'submitted', submittedAt: 'agora' }),
      patchPodcastVideoTake(db, job.id, 1, { videoId: 'vid_b', status: 'submitted' }),
      patchPodcastVideoWideClip(db, job.id, 0, { videoId: 'vid_w', status: 'submitted' }),
    ]);
    await patchPodcastVideoTake(db, job.id, 0, { error: null as unknown as string });
    got = (await getPodcastVideoJob(db, job.id))!;
    expect(got.state.audio?.masterAssetId).toBe('ast_m');
    expect(got.state.previewAssetId).toBe('ast_prev');
    expect(got.state.takes![0]).toMatchObject({ id: 'A-000', key: 'tk1', videoId: 'vid_a', status: 'submitted', submittedAt: 'agora', retake: 0 });
    expect(got.state.takes![0]!.error).toBeNull();
    expect(got.state.takes![1]).toMatchObject({ id: 'B-000', videoId: 'vid_b', status: 'submitted' });
    expect(got.state.wideClips![0]).toMatchObject({ key: 'wk1', videoId: 'vid_w' });

    // troca de fase atômica: só a primeira consulta passa de generating para editing
    await setPodcastVideoPhase(db, job.id, 'generating');
    expect((await listGeneratingPodcastVideoJobs(db, 50)).map((j) => j.id)).toContain(job.id);
    const [a, b] = await Promise.all([advancePodcastVideoPhase(db, job.id, 'generating', 'editing'), advancePodcastVideoPhase(db, job.id, 'generating', 'editing')]);
    expect([a, b].filter(Boolean).length).toBe(1);
    expect((await getPodcastVideoJob(db, job.id))!.phase).toBe('editing');
    await cancelPodcastVideoJob(db, job.id);
    // cancelado: a fase não muda mais
    await setPodcastVideoPhase(db, job.id, 'generating');
    expect((await getPodcastVideoJob(db, job.id))!.phase).toBe('canceled');
  });

  it('segunda aprovação: valor diferente do orçamento é CONFLICT; o certo põe na fila e soma ao estimado', async () => {
    const courseId = await newCourse();
    const job = await awaitingJob(courseId, 1.5);
    await expect(approvePodcastVideoStage(db, job.id, { approvedBy: userId, usd: 1.4 })).rejects.toThrow(/mudou/);
    const approved = await approvePodcastVideoStage(db, job.id, { approvedBy: userId, usd: 1.5 });
    expect(approved).toMatchObject({ status: 'queued', stage: 'video', phase: 'waiting' });
    expect(approved.costEstimatedUsd).toBeCloseTo(0.5 + 1.5, 6);
    expect(approved.state.videoApproval).toMatchObject({ by: userId, usd: 1.5 });
    // a mesma aprovação de novo: não está mais esperando
    await expect(approvePodcastVideoStage(db, job.id, { approvedBy: userId, usd: 1.5 })).rejects.toThrow(/não está esperando/);
    const events = await db.select().from(s.outboxEvents).where(eq(s.outboxEvents.type, 'podcast_video_job.queued'));
    expect(events.some((e) => (e.payload as { jobId?: string; stage?: string }).jobId === job.id && (e.payload as { stage?: string }).stage === 'video')).toBe(true);
    // simulado: a aprovação não soma nada ao estimado
    const simCourse = await newCourse();
    const sim = await awaitingJob(simCourse, 0, { simulated: true, costEstimatedUsd: 0 });
    const simApproved = await approvePodcastVideoStage(db, sim.id, { approvedBy: userId, usd: 0 });
    expect(simApproved.costEstimatedUsd).toBe(0);
    await cancelPodcastVideoJob(db, job.id);
    await cancelPodcastVideoJob(db, sim.id);
  });

  it('retomada: falha retomável volta à fila na mesma etapa; não retomável é recusada; cancelado na revisão volta a esperar', async () => {
    const courseId = await newCourse();
    const job = await awaitingJob(courseId, 2);
    await approvePodcastVideoStage(db, job.id, { approvedBy: userId, usd: 2 });
    const claimed = await claimPodcastVideoJob(db, job.id);
    expect(claimed).toMatchObject({ status: 'running', stage: 'video', phase: 'submitting' });
    // 429: volta para a fila sem fechar
    const retried = await failPodcastVideoJob(db, job.id, 'HeyGen 429', { retry: true });
    expect(retried).toMatchObject({ status: 'queued', phase: 'waiting', lastError: 'HeyGen 429' });
    await claimPodcastVideoJob(db, job.id);
    await failPodcastVideoJob(db, job.id, 'tomada A-000 recusada', { resumable: true });
    const failed = (await getPodcastVideoJob(db, job.id))!;
    expect(failed).toMatchObject({ status: 'failed', resumable: 1 });
    expect(publicPodcastVideoJob(failed).resumable).toBe(true);
    const resumed = await resumePodcastVideoJob(db, job.id);
    expect(resumed).toMatchObject({ status: 'queued', stage: 'video', attempts: 0, lastError: null });
    expect(resumed.state.takes?.length).toBe(2);
    await claimPodcastVideoJob(db, job.id);
    await failPodcastVideoJob(db, job.id, 'pago e não guardado', { resumable: false });
    await expect(resumePodcastVideoJob(db, job.id)).rejects.toThrow(/não pode ser retomada/);

    // cancelado enquanto esperava a segunda aprovação: retomar volta a esperar (nada é gerado sem aprovar de novo)
    const c2 = await newCourse();
    const waiting = await awaitingJob(c2, 3);
    expect((await cancelPodcastVideoJob(db, waiting.id))?.status).toBe('canceled');
    expect(await cancelPodcastVideoJob(db, waiting.id)).toBeNull();
    const back = await resumePodcastVideoJob(db, waiting.id);
    expect(back).toMatchObject({ status: 'awaiting_approval', phase: 'review', stage: 'audio' });
    // a vaga do curso volta a estar ocupada
    await expect(createPodcastVideoJob(db, jobInput(c2))).rejects.toThrow(/em andamento/);
    await cancelPodcastVideoJob(db, waiting.id);
  });

  it('remontagem: só de um episódio pronto; volta para a fila na etapa edit com o novo sorteio', async () => {
    const courseId = await newCourse();
    const job = await awaitingJob(courseId, 1);
    await expect(requestPodcastVideoEdit(db, job.id, { seed: 7 })).rejects.toThrow(/pronto/);
    await approvePodcastVideoStage(db, job.id, { approvedBy: userId, usd: 1 });
    await claimPodcastVideoJob(db, job.id);
    const out = await mkAsset();
    expect((await finishPodcastVideoJob(db, job.id, { outputAssetId: out, durationSeconds: 20, costActualUsd: 0.9 }))?.status).toBe('succeeded');
    const edit = await requestPodcastVideoEdit(db, job.id, { seed: 7, options: { reactions: false } });
    expect(edit).toMatchObject({ status: 'queued', stage: 'edit' });
    expect(edit.input.seed).toBe(7);
    expect(edit.input.options).toMatchObject({ reactions: false, aiNotice: true });
    expect((await claimPodcastVideoJob(db, job.id))?.phase).toBe('editing');
    await failPodcastVideoJob(db, job.id, 'x', { resumable: true });
  });

  it('varredura: fases comuns vencem em 30 min; a fase generating tem prazo próprio', async () => {
    const mk = async (phase: string, ageMs: number) => {
      const courseId = await newCourse();
      const job = await createPodcastVideoJob(db, jobInput(courseId));
      await claimPodcastVideoJob(db, job.id);
      await setPodcastVideoPhase(db, job.id, phase);
      await db.update(s.coursePodcastVideoJobs).set({ updatedAt: new Date(Date.now() - ageMs) }).where(eq(s.coursePodcastVideoJobs.id, job.id));
      return job.id;
    };
    const H = 60 * 60 * 1000;
    const planningOld = await mk('planning', 1 * H);
    const planningNew = await mk('planning', 60 * 1000);
    const generatingMid = await mk('generating', 1 * H);
    const generatingOld = await mk('generating', 7 * H);
    const swept = (await sweepStalePodcastVideoJobs(db, { maxAgeMs: 30 * 60 * 1000, generatingMaxAgeMs: 6 * H })).map((r) => r.id);
    expect(swept).toContain(planningOld);
    expect(swept).toContain(generatingOld);
    expect(swept).not.toContain(planningNew);
    expect(swept).not.toContain(generatingMid);
    const after = (await getPodcastVideoJob(db, planningOld))!;
    expect(after).toMatchObject({ status: 'failed', resumable: 1 });
    for (const id of [planningNew, generatingMid]) await cancelPodcastVideoJob(db, id);
  });

  it('gasto: entra no teto de 24 h de mídia (real; simulado não conta; parado no meio conta o que pode ter sido cobrado)', async () => {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const before = await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since });
    const vidBefore = await podcastVideoSpendSince(db, { workspaceId: seeded.workspaceId, since });
    const courseId = await newCourse();
    const job = await createPodcastVideoJob(db, jobInput(courseId, { costEstimatedUsd: 1.25 }));
    await claimPodcastVideoJob(db, job.id);
    const open = await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since });
    expect(open.committedUsd).toBeCloseTo(before.committedUsd + 1.25, 5);
    const vidOpen = await podcastVideoSpendSince(db, { workspaceId: seeded.workspaceId, since });
    expect(vidOpen.committedUsd).toBeCloseTo(vidBefore.committedUsd + 1.25, 5);
    expect(vidOpen.openItems).toBe(vidBefore.openItems + 1);
    expect((await podcastVideoSpendSince(db, { workspaceId: seeded.workspaceId, courseId, since })).items).toBe(1);
    // esperando a segunda aprovação: vale o maior entre o aprovado e o já gasto
    await awaitPodcastVideoApproval(db, job.id, { videoQuote: quote(3), costActualUsd: 0.2, creditsActual: 10, durationSeconds: 20 });
    expect((await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since })).committedUsd).toBeCloseTo(before.committedUsd + 1.25, 5);
    await approvePodcastVideoStage(db, job.id, { approvedBy: userId, usd: 3 });
    expect((await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since })).committedUsd).toBeCloseTo(before.committedUsd + 4.25, 5);
    await claimPodcastVideoJob(db, job.id);
    await finishPodcastVideoJob(db, job.id, { outputAssetId: await mkAsset(), durationSeconds: 20, costActualUsd: 2.1 });
    const done = await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since });
    expect(done.committedUsd).toBeCloseTo(before.committedUsd + 2.1, 5);
    expect(done.actualUsd).toBeCloseTo(before.actualUsd + 2.1, 5);
    // simulado não conta; cancelado também não
    const simCourse = await newCourse();
    const sim = await createPodcastVideoJob(db, jobInput(simCourse, { simulated: true, costEstimatedUsd: 9 }));
    expect((await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since })).committedUsd).toBeCloseTo(done.committedUsd, 5);
    await cancelPodcastVideoJob(db, sim.id);
    const c3 = await newCourse();
    const canceled = await createPodcastVideoJob(db, jobInput(c3, { costEstimatedUsd: 5 }));
    await cancelPodcastVideoJob(db, canceled.id);
    expect((await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since })).committedUsd).toBeCloseTo(done.committedUsd, 5);
    // cancelado depois de pagar o áudio (sem a segunda aprovação): conta o que foi pago
    const c4 = await newCourse();
    const paidAudio = await createPodcastVideoJob(db, jobInput(c4, { costEstimatedUsd: 0.5 }));
    await claimPodcastVideoJob(db, paidAudio.id);
    await awaitPodcastVideoApproval(db, paidAudio.id, { videoQuote: quote(3), costActualUsd: 0.2, creditsActual: 10, durationSeconds: 20 });
    await cancelPodcastVideoJob(db, paidAudio.id);
    expect((await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since })).committedUsd).toBeCloseTo(done.committedUsd + 0.2, 5);
    // cancelado ou com falha depois da segunda aprovação: tomadas podem ter sido pedidas, vale o aprovado
    const c5 = await newCourse();
    const midVideo = await createPodcastVideoJob(db, jobInput(c5, { costEstimatedUsd: 0.5 }));
    await claimPodcastVideoJob(db, midVideo.id);
    await awaitPodcastVideoApproval(db, midVideo.id, { videoQuote: quote(3), costActualUsd: 0.2, creditsActual: 10, durationSeconds: 20 });
    await approvePodcastVideoStage(db, midVideo.id, { approvedBy: userId, usd: 3 });
    await claimPodcastVideoJob(db, midVideo.id);
    await failPodcastVideoJob(db, midVideo.id, 'o HeyGen recusou uma tomada', { resumable: true });
    expect((await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since })).committedUsd).toBeCloseTo(done.committedUsd + 0.2 + 3.5, 5);
    await resumePodcastVideoJob(db, midVideo.id);
    await cancelPodcastVideoJob(db, midVideo.id);
    expect((await mediaSpendSince(db, { workspaceId: seeded.workspaceId, since })).committedUsd).toBeCloseTo(done.committedUsd + 0.2 + 3.5, 5);
  });

  it('reaproveitamento por chave: partes completas (com trechos) e tomadas/clipes com vídeo, do mesmo modo', async () => {
    const courseId = await newCourse();
    const job = await createPodcastVideoJob(db, jobInput(courseId, { parts: [
      { index: 0, key: 'rk0', chars: 30, falaIds: ['f1'], inputs: [] },
      { index: 1, key: 'rk1', chars: 45, falaIds: ['f2'], inputs: [] },
      { index: 2, key: 'rk2', chars: 45, falaIds: ['f3'], inputs: [] },
    ] }));
    await claimPodcastVideoJob(db, job.id);
    // completa
    await patchPodcastVideoPart(db, job.id, 0, { rawAssetId: 'raw0', assetId: 'mp3_0', segments: [{ voiceId: 'vb', start: 0, end: 1.5, inputIndex: 0 }] });
    // paga, mas só com o bruto (queda no meio): não é reaproveitável
    await patchPodcastVideoPart(db, job.id, 1, { rawAssetId: 'raw1' });
    // com MP3 mas sem trechos: não é reaproveitável
    await patchPodcastVideoPart(db, job.id, 2, { assetId: 'mp3_2' });
    const parts = await reusablePodcastVideoParts(db, { workspaceId: seeded.workspaceId, keys: ['rk0', 'rk1', 'rk2'], simulated: false });
    expect([...parts.keys()]).toEqual(['rk0']);
    expect(parts.get('rk0')).toMatchObject({ jobId: job.id, part: { assetId: 'mp3_0', rawAssetId: 'raw0' } });
    expect((await reusablePodcastVideoParts(db, { workspaceId: seeded.workspaceId, keys: ['rk0'], simulated: true })).size).toBe(0);
    expect((await reusablePodcastVideoParts(db, { workspaceId: seeded.workspaceId, keys: ['rk0'], simulated: false, excludeJobId: job.id })).size).toBe(0);

    await patchPodcastVideoState(db, job.id, {
      takes: [{ ...take('A-000', 'A', 0, 10, 'ck_a'), assetId: 'vid_asset_a', durationSeconds: 10, status: 'completed' }, take('B-000', 'B', 0, 10, 'ck_b')],
      wideClips: [{ key: 'ck_w', seconds: 10, status: 'completed', assetId: 'vid_asset_w' }],
    });
    const clips = await reusablePodcastVideoClips(db, { workspaceId: seeded.workspaceId, keys: ['ck_a', 'ck_b', 'ck_w'], simulated: false });
    expect(clips.get('ck_a')).toEqual({ assetId: 'vid_asset_a', durationSeconds: 10, jobId: job.id });
    expect(clips.get('ck_w')).toMatchObject({ assetId: 'vid_asset_w', jobId: job.id });
    expect(clips.has('ck_b')).toBe(false);
    expect((await reusablePodcastVideoClips(db, { workspaceId: seeded.workspaceId, keys: ['ck_a'], simulated: true })).size).toBe(0);
    expect((await reusablePodcastVideoClips(db, { workspaceId: seeded.workspaceId, keys: ['ck_a'], simulated: false, excludeJobId: job.id })).size).toBe(0);
    await cancelPodcastVideoJob(db, job.id);
  });
});
