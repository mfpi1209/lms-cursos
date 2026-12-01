import { z } from 'zod';
import { authoring, getDb, media, podcastVideo, DomainError } from '@lms/db';
import { parseBody, route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { getMediaConfig } from '@/server/media';
import { mediaBudgetCheck } from '@/server/spend';
import { buildPodcastVideoPlan, PodcastVideoChoiceSchema, podcastVideoJobInput, podcastVideoJobParts, podcastVideoQuote } from '@/server/podcast-video';

const Schema = PodcastVideoChoiceSchema.extend({
  /** impressão do roteiro do orçamento mostrado; mudou = 409 (calcule de novo) */
  scriptHash: z.string().min(1).max(40),
  /** confirmação explícita de ação paga */
  confirmPaid: z.literal(true),
});

/**
 * Primeira aprovação ("Aprovar e gravar o áudio"): recalcula o orçamento no servidor, confere que o roteiro é o do
 * orçamento mostrado, impõe o teto de 24 h sobre o valor do ÁUDIO (402) e cria a produção com quem aprovou e quando.
 * Partes já gravadas no workspace entram prontas (custo zero). Ensaio ou modo de demonstração: simulado, nada cobrado.
 * O vídeo só é gerado depois da segunda aprovação (`jobs/[jobId]/approve-video`).
 */
export async function POST(req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const body = await parseBody(req, Schema);
    const db = getDb();
    const draft = await authoring.getDraft(db, courseId);
    if (!draft) throw new DomainError('NOT_FOUND', 'Rascunho não encontrado');
    const cfg = getMediaConfig();
    const simulated = cfg.simulation || body.rehearsal;
    const plan = await buildPodcastVideoPlan(db, viewer.workspace.id, draft.document, body);
    if (plan.scriptHash !== body.scriptHash) throw new DomainError('CONFLICT', 'O roteiro mudou desde o orçamento; calcule de novo antes de produzir.', { reason: 'script_changed' });
    const q = await podcastVideoQuote(db, viewer.workspace.id, plan, { method: plan.method, wide: plan.wide, simulated });
    const budget = simulated ? null : media.assertWithinBudget(await mediaBudgetCheck(viewer.workspace.id, q.audioUsd));
    const job = await podcastVideo.createPodcastVideoJob(db, {
      workspaceId: viewer.workspace.id,
      courseId,
      scriptHash: plan.scriptHash,
      input: podcastVideoJobInput(plan),
      parts: podcastVideoJobParts(plan, q.reuse),
      totalChars: q.totalChars,
      chargedChars: q.chargedChars,
      costEstimatedUsd: simulated ? 0 : q.audioUsd,
      simulated,
      approvedBy: viewer.user.id,
      approvedAt: new Date(),
    });
    return { job: podcastVideo.publicPodcastVideoJob(job), budget, mode: cfg.mode };
  });
}
