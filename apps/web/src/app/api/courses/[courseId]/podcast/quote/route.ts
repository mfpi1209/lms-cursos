import { authoring, getDb, DomainError } from '@lms/db';
import { route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { getMediaConfig } from '@/server/media';
import { mediaBudgetCheck } from '@/server/spend';
import { podcastQuote, podcastRecordingPlan } from '@/server/podcast';

/**
 * Orçamento da gravação do podcast: partes (até 2.000 caracteres cada), caracteres cobrados (partes já gravadas no
 * workspace custam zero), dólares pela tabela de preços e créditos estimados (0,4 por caractere), duração estimada
 * e o teto de 24 h de mídia. Nada é criado nem cobrado aqui.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const db = getDb();
    const draft = await authoring.getDraft(db, courseId);
    if (!draft) throw new DomainError('NOT_FOUND', 'Rascunho não encontrado');
    const cfg = getMediaConfig();
    const plan = podcastRecordingPlan(draft.document);
    const q = await podcastQuote(db, viewer.workspace.id, plan, cfg.simulation);
    const budget = cfg.simulation ? null : await mediaBudgetCheck(viewer.workspace.id, q.estimatedUsd);
    return {
      scriptHash: plan.scriptHash, draftRevision: draft.revision, mode: cfg.mode, simulated: cfg.simulation,
      parts: q.parts, reusedParts: q.reusedParts, totalChars: q.totalChars, chargedChars: q.chargedChars, estimatedUsd: q.estimatedUsd, estimatedCredits: q.estimatedCredits,
      estimatedSeconds: q.estimatedSeconds, modelId: q.modelId, voices: { A: plan.names.A ?? plan.voices.A, B: plan.names.B ?? plan.voices.B }, ruleIssues: plan.ruleIssues, budget,
    };
  });
}
