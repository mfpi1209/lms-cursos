import { authoring, getDb, podcastVideo, DomainError } from '@lms/db';
import { podcastVideoPrices } from '@lms/media';
import { route } from '@/server/http';
import { requireStaff } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { getMediaConfig } from '@/server/media';
import { podcastVideoPresenterOptions, podcastVideoScriptSummary, suggestPodcastVideoPair } from '@/server/podcast-video';

/**
 * Estado do podcast em vídeo do curso: modo de mídia, resumo do roteiro do podcast, apresentadores possíveis (da
 * biblioteca), a dupla sugerida, as últimas produções e a tabela de preços. Nada é gravado nem cobrado.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireStaff();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const db = getDb();
    const draft = await authoring.getDraft(db, courseId);
    if (!draft) throw new DomainError('NOT_FOUND', 'Rascunho não encontrado');
    const cfg = getMediaConfig();
    const doc = draft.document;
    const [presenters, jobs] = await Promise.all([podcastVideoPresenterOptions(db, viewer.workspace.id), podcastVideo.listPodcastVideoJobs(db, courseId, 5)]);
    const courseVoice = doc.presentation.voiceProvider === 'elevenlabs' ? doc.presentation.voiceId : null;
    const suggestion = suggestPodcastVideoPair(presenters, { course: courseVoice, second: doc.extras?.podcast?.options.secondVoice?.voiceId ?? null });
    return {
      mode: cfg.mode,
      simulation: cfg.simulation,
      script: podcastVideoScriptSummary(doc),
      presenters,
      suggestion,
      jobs: jobs.map(podcastVideo.publicPodcastVideoJob),
      prices: podcastVideoPrices(),
    };
  });
}
