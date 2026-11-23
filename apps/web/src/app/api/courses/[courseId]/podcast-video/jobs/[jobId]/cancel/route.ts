import { getDb, podcastVideo, DomainError } from '@lms/db';
import { route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { requirePodcastVideoJob } from '@/server/podcast-video';

/** Cancela (ou descarta) a produção aberta: o worker confere antes de cada pedido pago, então nada novo é cobrado. */
export async function POST(_req: Request, ctx: { params: Promise<{ courseId: string; jobId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId, jobId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const db = getDb();
    await requirePodcastVideoJob(db, courseId, jobId);
    const row = await podcastVideo.cancelPodcastVideoJob(db, jobId);
    if (!row) throw new DomainError('CONFLICT', 'A produção já terminou');
    return { job: podcastVideo.publicPodcastVideoJob(row) };
  });
}
