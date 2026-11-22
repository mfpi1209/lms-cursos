import { getDb, podcast } from '@lms/db';
import { route } from '@/server/http';
import { requireStaff } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { getMediaConfig } from '@/server/media';

/** Estado das gravações do podcast do curso (a mais recente primeiro) e o modo de mídia (demonstração ou real). */
export async function GET(_req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireStaff();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const cfg = getMediaConfig();
    const jobs = await podcast.listPodcastJobs(getDb(), courseId, 5);
    return { mode: cfg.mode, simulation: cfg.simulation, jobs: jobs.map(podcast.publicPodcastJob) };
  });
}
