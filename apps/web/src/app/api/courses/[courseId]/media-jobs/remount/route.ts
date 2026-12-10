import { z } from 'zod';
import { getDb, authoring, media, DomainError, type Database } from '@lms/db';
import type { CourseDocument } from '@lms/course-schema';
import { parseBody, route } from '@/server/http';
import { requireEditor, requireStaff } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { ADJUST_PROVIDER, ADJUST_VERSION, remountCandidates, sceneAdjustJob, type RemountCandidate } from '@/server/adjust';

/**
 * Remontar SEM CUSTO os vídeos dirigidos do curso (ou de uma aula) com o motor de montagem atual: as pausas e
 * emendas novas chegam aos vídeos prontos sem gerar nada pago. Cada cena vira um job de ajuste `remount` (só ffmpeg
 * no worker, custo 0): mesma fala, mesmos cortes do ajuste fino; a direção do rascunho e a marca de desatualizado
 * não mudam. Cena editada depois do vídeo fica de fora (remontar mudaria a fala). Publicar leva os vídeos aos alunos.
 */

const BodySchema = z.object({ lessonId: z.string().min(1).max(64).optional() });

type Skipped = RemountCandidate & { reason: string };
type Ready = RemountCandidate & { built: Extract<ReturnType<typeof sceneAdjustJob>, { input: unknown }> };

/** Separa as cenas que podem ser remontadas agora das que ficam de fora (com o motivo). Só lê. */
async function plan(db: Database, doc: CourseDocument, courseId: string, lessonId?: string): Promise<{ ready: Ready[]; skipped: Skipped[] }> {
  const ready: Ready[] = [];
  const skipped: Skipped[] = [];
  for (const c of remountCandidates(doc, lessonId)) {
    const source = await media.getJob(db, c.jobId);
    if (!source || source.courseId !== courseId) {
      skipped.push({ ...c, reason: 'O job que gerou este vídeo não foi encontrado' });
      continue;
    }
    const built = sceneAdjustJob({ target: 'scene', lessonId: c.lessonId, nodeId: c.nodeId, drop: [], cut: [], remount: true }, doc, source);
    if ('error' in built) {
      skipped.push({ ...c, reason: built.error });
      continue;
    }
    if (await media.findOpenJobForNode(db, courseId, c.lessonId, c.nodeId)) {
      skipped.push({ ...c, reason: 'Já há um vídeo em andamento para esta cena' });
      continue;
    }
    ready.push({ ...c, built });
  }
  return { ready, skipped };
}

/** Quantas cenas do curso (ou da aula `lessonId`) podem ser remontadas agora. */
export async function GET(req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireStaff();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const lessonId = new URL(req.url).searchParams.get('lessonId') || undefined;
    const db = getDb();
    const draft = await authoring.getDraft(db, courseId);
    if (!draft) throw new DomainError('NOT_FOUND', 'Rascunho não encontrado');
    const p = await plan(db, draft.document, courseId, lessonId);
    return { scenes: p.ready.length, skipped: p.skipped.length };
  });
}

/** Enfileira a remontagem de cada cena elegível; devolve quantas entraram e por que as outras ficaram de fora. */
export async function POST(req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const body = await parseBody(req, BodySchema);
    const db = getDb();
    const draft = await authoring.getDraft(db, courseId);
    if (!draft) throw new DomainError('NOT_FOUND', 'Rascunho não encontrado');
    const { ready, skipped } = await plan(db, draft.document, courseId, body.lessonId);
    const queued: Array<{ lessonId: string; nodeId: string; jobId: string }> = [];
    for (const r of ready) {
      try {
        const job = await media.createJob(db, {
          workspaceId: viewer.workspace.id, courseId, lessonId: r.lessonId, nodeId: r.built.nodeId, kind: 'video', provider: ADJUST_PROVIDER, adapterVersion: ADJUST_VERSION,
          sceneHash: r.built.sceneHash, input: r.built.input as unknown as Record<string, unknown>, createdBy: viewer.user.id, simulated: false, costEstimatedUsd: 0,
        });
        queued.push({ lessonId: r.lessonId, nodeId: r.nodeId, jobId: job.id });
      } catch (e) {
        // outro pedido para a mesma cena entrou entre a conferência e a criação: esta fica de fora, o lote segue
        if (e instanceof DomainError && e.code === 'CONFLICT') skipped.push({ lessonId: r.lessonId, nodeId: r.nodeId, title: r.title, jobId: r.jobId, reason: 'Já há um vídeo em andamento para esta cena' });
        else throw e;
      }
    }
    return { queued: queued.length, jobs: queued, skipped };
  });
}
