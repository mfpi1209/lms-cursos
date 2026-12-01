import { getDb, podcastVideo } from '@lms/db';
import { route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { requirePodcastVideoJob } from '@/server/podcast-video';

/**
 * Retoma uma produção que parou de modo seguro (ou foi cancelada), na mesma etapa: o que já está guardado é
 * reaproveitado. Cancelada esperando a aprovação do vídeo, volta a esperar (nada é gerado sem aprovar de novo).
 */
export async function POST(_req: Request, ctx: { params: Promise<{ courseId: string; jobId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId, jobId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const db = getDb();
    await requirePodcastVideoJob(db, courseId, jobId);
    const row = await podcastVideo.resumePodcastVideoJob(db, jobId);
    return { job: podcastVideo.publicPodcastVideoJob(row) };
  });
}
