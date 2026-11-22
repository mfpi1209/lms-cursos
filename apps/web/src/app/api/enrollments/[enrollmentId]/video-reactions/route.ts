import { z } from 'zod';
import { getDb, videoReactions } from '@lms/db';
import { parseBody, route } from '@/server/http';
import { requireViewer } from '@/server/viewer';
import { requireOwnEnrollment } from '@/server/learner';
import { takeVideoReactionSlot } from '@/server/video-reactions';

const Body = z.object({
  lessonId: z.string().min(1).max(64),
  nodeId: z.string().min(1).max(64),
  /** `null` desmarca */
  value: z.enum(['up', 'down']).nullable(),
});

/**
 * "Joinha" nos vídeos: as marcações do próprio aluno nesta matrícula (gostei / não gostei por cena). Ninguém vê a
 * contagem dos outros por aqui. Só o dono da matrícula (outra conta recebe 404); matrícula cancelada recebe 403.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ enrollmentId: string }> }) {
  return route(async () => {
    const viewer = await requireViewer();
    const { enrollmentId } = await ctx.params;
    await requireOwnEnrollment(viewer, enrollmentId);
    const reactions = await videoReactions.listOwnReactions(getDb(), { enrollmentId, userId: viewer.user.id });
    return { reactions };
  });
}

/**
 * Grava, troca ou remove (`value: null`) a opinião sobre uma cena com vídeo. A aula e a cena precisam existir na
 * versão da matrícula e a cena precisa ter vídeo (ver `videoReactions.setReaction`). Resposta: o que ficou valendo.
 */
export async function PUT(req: Request, ctx: { params: Promise<{ enrollmentId: string }> }) {
  return route(async () => {
    const viewer = await requireViewer();
    const { enrollmentId } = await ctx.params;
    await requireOwnEnrollment(viewer, enrollmentId);
    const body = await parseBody(req, Body);
    takeVideoReactionSlot(viewer.user.id);
    const reaction = await videoReactions.setReaction(getDb(), { enrollmentId, userId: viewer.user.id, lessonId: body.lessonId, nodeId: body.nodeId, value: body.value });
    return { reaction };
  });
}
