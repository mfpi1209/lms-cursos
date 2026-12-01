import { authoring, getDb, DomainError } from '@lms/db';
import { parseBody, route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { getMediaConfig } from '@/server/media';
import { mediaBudgetCheck } from '@/server/spend';
import { buildPodcastVideoPlan, PodcastVideoChoiceSchema, podcastVideoQuote } from '@/server/podcast-video';

/**
 * Orçamento do podcast em vídeo: o áudio (cobrado na etapa 1, valor exato) e a ESTIMATIVA do vídeo (cobrado só na
 * etapa 2, com o valor exato depois do áudio). O teto de 24 h confere o áudio; `budgetTotal` é só informativo.
 * Nada é criado nem cobrado aqui.
 */
export async function POST(req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const body = await parseBody(req, PodcastVideoChoiceSchema);
    const db = getDb();
    const draft = await authoring.getDraft(db, courseId);
    if (!draft) throw new DomainError('NOT_FOUND', 'Rascunho não encontrado');
    const cfg = getMediaConfig();
    const simulated = cfg.simulation || body.rehearsal;
    const plan = await buildPodcastVideoPlan(db, viewer.workspace.id, draft.document, body);
    const { reuse: _reuse, ...q } = await podcastVideoQuote(db, viewer.workspace.id, plan, { method: plan.method, wide: plan.wide, simulated });
    void _reuse;
    const [budget, budgetTotal] = simulated ? [null, null] : await Promise.all([mediaBudgetCheck(viewer.workspace.id, q.audioUsd), mediaBudgetCheck(viewer.workspace.id, q.totalEstimateUsd)]);
    return {
      ...q,
      scriptHash: plan.scriptHash,
      mode: cfg.mode,
      simulated,
      rehearsal: plan.rehearsal,
      aiNoticeForced: plan.aiNoticeForced,
      options: plan.options,
      presenters: {
        A: { name: plan.presenters.A.name, real: plan.presenters.A.real, lookLabel: plan.presenters.A.lookLabel ?? null },
        B: { name: plan.presenters.B.name, real: plan.presenters.B.real, lookLabel: plan.presenters.B.lookLabel ?? null },
      },
      budget,
      budgetTotal,
    };
  });
}
