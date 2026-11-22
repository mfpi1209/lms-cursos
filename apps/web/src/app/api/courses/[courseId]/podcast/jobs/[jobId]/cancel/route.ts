import { getDb, podcast, DomainError } from '@lms/db';
import { route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';

/** Cancela a gravação aberta: o worker confere antes de cada parte paga, então nada novo é cobrado depois disto. */
export async function POST(_req: Request, ctx: { params: Promise<{ courseId: string; jobId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId, jobId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const db = getDb();
    const job = await podcast.getPodcastJob(db, jobId);
    if (!job || job.courseId !== courseId) throw new DomainError('NOT_FOUND', 'Gravação não encontrada');
    const row = await podcast.cancelPodcastJob(db, jobId);
    if (!row) throw new DomainError('CONFLICT', 'A gravação já terminou');
    return { job: podcast.publicPodcastJob(row) };
  });
}
