import { z } from 'zod';
import { authoring, getDb, media, podcast, DomainError } from '@lms/db';
import { parseBody, route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { getMediaConfig } from '@/server/media';
import { mediaBudgetCheck } from '@/server/spend';
import { podcastQuote, podcastRecordingPlan } from '@/server/podcast';

const Schema = z.object({
  /** impressão do roteiro do orçamento mostrado; mudou = 409 (calcule de novo) */
  scriptHash: z.string().min(1).max(40),
  /** confirmação explícita de ação paga */
  confirmPaid: z.literal(true),
});

/**
 * "Aprovar e gravar": recalcula o orçamento no servidor, confere que o roteiro é o do orçamento mostrado, impõe o
 * teto de 24 h de mídia (402) e cria a gravação com quem aprovou e quando. Partes já gravadas no workspace entram
 * prontas (custo zero). Em modo de demonstração, a gravação é simulada (silêncio) e nada é cobrado.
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
    const plan = podcastRecordingPlan(draft.document);
    if (plan.scriptHash !== body.scriptHash) throw new DomainError('CONFLICT', 'O roteiro mudou desde o orçamento; calcule de novo antes de gravar.', { reason: 'script_changed' });
    const q = await podcastQuote(db, viewer.workspace.id, plan, cfg.simulation);
    const budget = cfg.simulation ? null : media.assertWithinBudget(await mediaBudgetCheck(viewer.workspace.id, q.estimatedUsd));
    const now = new Date();
    const job = await podcast.createPodcastJob(db, {
      workspaceId: viewer.workspace.id, courseId, scriptHash: plan.scriptHash,
      input: { scriptHash: plan.scriptHash, modelId: q.modelId, outputFormat: q.outputFormat, voices: plan.voices, voiceNames: plan.names, lines: plan.lines, estimatedSeconds: plan.estimatedSeconds },
      parts: plan.parts.map((p) => {
        const r = q.reuse.get(p.key);
        return { index: p.index, key: p.key, chars: p.chars, falaIds: p.falaIds, inputs: p.inputs, ...(r ? { assetId: r.assetId, reusedFrom: r.jobId } : {}) };
      }),
      totalChars: q.totalChars, chargedChars: q.chargedChars, costEstimatedUsd: cfg.simulation ? 0 : q.estimatedUsd, creditsEstimated: cfg.simulation ? 0 : q.estimatedCredits,
      simulated: cfg.simulation, approvedBy: viewer.user.id, approvedAt: now,
    });
    return { job: podcast.publicPodcastJob(job), budget, mode: cfg.mode };
  });
}
