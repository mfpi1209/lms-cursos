import { z } from 'zod';
import { getDb, podcastVideo } from '@lms/db';
import { parseBody, route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { podcastVideoEditInput, requirePodcastVideoJob } from '@/server/podcast-video';

const Schema = z.object({
  /** novo sorteio dos cortes */
  reshuffle: z.boolean().optional(),
  options: z.object({ reactions: z.boolean().optional(), titleCard: z.boolean().optional(), aiNotice: z.boolean().optional() }).optional(),
});

/**
 * Remontagem sem custo de um episódio pronto: novo sorteio dos cortes e/ou outras opções, com as tomadas que já
 * existem. O aviso de IA continua ligado com apresentador real.
 */
export async function POST(req: Request, ctx: { params: Promise<{ courseId: string; jobId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId, jobId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const body = await parseBody(req, Schema);
    const db = getDb();
    const job = await requirePodcastVideoJob(db, courseId, jobId);
    const next = podcastVideoEditInput(job.input, body);
    const row = await podcastVideo.requestPodcastVideoEdit(db, jobId, next);
    return { job: podcastVideo.publicPodcastVideoJob(row) };
  });
}
