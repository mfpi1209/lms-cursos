import { getDb, podcast, DomainError } from '@lms/db';
import { route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';

/**
 * Retoma uma gravação que parou de modo seguro: as partes já guardadas são reaproveitadas e só as que faltam são
 * pedidas (e pagas). Falha depois de uma cobrança sem o áudio guardado não é retomável.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ courseId: string; jobId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId, jobId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const db = getDb();
    const job = await podcast.getPodcastJob(db, jobId);
    if (!job || job.courseId !== courseId) throw new DomainError('NOT_FOUND', 'Gravação não encontrada');
    const row = await podcast.resumePodcastJob(db, jobId);
    return { job: podcast.publicPodcastJob(row) };
  });
}
