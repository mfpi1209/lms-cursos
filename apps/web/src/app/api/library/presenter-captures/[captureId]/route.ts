import { getDb } from '@lms/db';
import { getStorage } from '@lms/media';
import { route } from '@/server/http';
import { HttpError, requireEditor } from '@/server/viewer';
import { removeCapture } from '@/server/presenter-capture';

export const runtime = 'nodejs';

/**
 * Exclui um apresentador real: apaga as fotos e a voz do storage e, em seguida, os registros (captura, autorização e
 * assets). Não tem volta. Fica só a linha de auditoria (`presenter_capture.delete`), sem nome nem arquivo.
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ captureId: string }> }) {
  return route(async () => {
    const viewer = await requireEditor();
    const { captureId } = await ctx.params;
    if (!/^pcap_[0-9a-z]{8,40}$/.test(captureId)) throw new HttpError(400, 'Identificador inválido');
    return removeCapture({ db: getDb(), storage: await getStorage() }, { workspaceId: viewer.workspace.id, userId: viewer.user.id }, captureId);
  });
}
