import { z } from 'zod';
import { agent, authoring, getDb, DomainError } from '@lms/db';
import { podcastOf } from '@lms/course-schema';
import { parseBody, route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { enqueueRun } from '@/server/agent';

const Schema = z.object({}).default({});

/**
 * Enfileira "Gerar roteiro do podcast" (tarefa `podcast_script`): a IA escreve o diálogo, confere contra o texto das
 * aulas e repara (até 2 vezes). Vira proposta; aplicar leva o roteiro para a revisão humana. Só com o podcast ligado.
 * Teto de IA e trava de gasto valem como nas outras tarefas (`enqueueRun`).
 */
export async function POST(req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    if (req.headers.get('content-type')?.includes('json')) await parseBody(req, Schema);
    const draft = await authoring.getDraft(getDb(), courseId);
    if (!draft) throw new DomainError('NOT_FOUND', 'Rascunho não encontrado');
    if (!podcastOf(draft.document)?.options.enabled) throw new DomainError('VALIDATION', 'Ligue o podcast em "Extras do curso" antes de gerar o roteiro.');
    const run = await enqueueRun(viewer, { courseId, task: 'podcast_script' });
    return { run: agent.publicRun(run) };
  });
}
