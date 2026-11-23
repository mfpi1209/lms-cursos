import { z } from 'zod';
import { getDb, media, podcastVideo } from '@lms/db';
import { parseBody, route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { mediaBudgetCheck } from '@/server/spend';
import { assertRealPresentersAuthorized, requirePodcastVideoJob } from '@/server/podcast-video';

const Schema = z.object({
  /** valor exato do vídeo mostrado na tela; diferente do orçamento guardado = 409 */
  usd: z.number().min(0).max(100000),
  /** confirmação explícita de ação paga */
  confirmPaid: z.literal(true),
});

/**
 * Segunda aprovação ("Aprovar e gerar o vídeo"): relê a produção; em produção real confere de novo a autorização dos
 * apresentadores reais e o teto de 24 h com o valor do orçamento guardado (402), e põe a etapa de vídeo na fila.
 */
export async function POST(req: Request, ctx: { params: Promise<{ courseId: string; jobId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId, jobId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const body = await parseBody(req, Schema);
    const db = getDb();
    const job = await requirePodcastVideoJob(db, courseId, jobId);
    let budget: media.BudgetCheck | null = null;
    if (job.simulated !== 1) {
      await assertRealPresentersAuthorized(db, viewer.workspace.id, [job.input.presenters.A, job.input.presenters.B]);
      const quote = job.state?.videoQuote;
      if (quote) budget = media.assertWithinBudget(await mediaBudgetCheck(viewer.workspace.id, quote.totalUsd));
    }
    const row = await podcastVideo.approvePodcastVideoStage(db, jobId, { approvedBy: viewer.user.id, usd: body.usd });
    return { job: podcastVideo.publicPodcastVideoJob(row), budget };
  });
}
