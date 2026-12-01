import { z } from 'zod';
import { agent } from '@lms/db';
import { parseBody, route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';
import { enqueueRun } from '@/server/agent';

const Schema = z.object({ instruction: z.string().max(2000).optional() }).default({});

/**
 * Enfileira "Gerar ideias-chave do mapa mental" (tarefa `mind_map`): a IA lê o texto de cada aula com cenas e
 * propõe de 2 a 5 ideias por aula. Vira proposta; nada muda no curso até aplicar. Teto de IA e trava de gasto
 * valem como nas outras tarefas (`enqueueRun`).
 */
export async function POST(req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const body = req.headers.get('content-type')?.includes('json') ? await parseBody(req, Schema) : {};
    const run = await enqueueRun(viewer, { courseId, task: 'mind_map', instruction: body.instruction });
    return { run: agent.publicRun(run) };
  });
}
