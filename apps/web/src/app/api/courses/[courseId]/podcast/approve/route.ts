import { z } from 'zod';
import { authoring, getDb } from '@lms/db';
import { parseBody, route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { requireCourseInWorkspace } from '@/server/courses';

const Schema = z.object({ expectedRevision: z.number().int().min(1) });

/**
 * "Aprovar roteiro": grava no rascunho a impressão das falas atuais, quem aprovou e quando. Editar uma fala depois
 * volta o roteiro para "a aprovar" (a impressão deixa de bater). Nada é gravado em áudio sem roteiro aprovado.
 */
export async function POST(req: Request, ctx: { params: Promise<{ courseId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { courseId } = await ctx.params;
    await requireCourseInWorkspace(viewer, courseId);
    const body = await parseBody(req, Schema);
    const r = await authoring.approvePodcastScript(getDb(), { courseId, expectedRevision: body.expectedRevision, userId: viewer.user.id, userName: viewer.user.name });
    return { revision: r.revision, approval: r.approval };
  });
}
