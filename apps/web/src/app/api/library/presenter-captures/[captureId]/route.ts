import { getDb } from '@lms/db';
import { getStorage } from '@lms/media';
import { NextResponse } from 'next/server';
import { requireEditor } from '@/server/viewer';
import { removeCapture } from '@/server/presenter-capture';
import { captureIdOf, generationError, getGenerationProviders } from '../_lib/generation';

export const runtime = 'nodejs';

/**
 * Exclui um apresentador real. Se já existe avatar ou voz num fornecedor, apaga primeiro LÁ (HeyGen e ElevenLabs) e
 * tira o instrutor e o kit da biblioteca; depois apaga as fotos e a voz do storage e os registros (captura,
 * autorização e assets). Não tem volta. Fica só a auditoria, sem nome nem arquivo.
 */
export async function DELETE(_req: Request, ctx: { params: Promise<{ captureId: string }> }) {
  try {
    const viewer = await requireEditor();
    const captureId = await captureIdOf(ctx);
    const providers = getGenerationProviders();
    const r = await removeCapture({ db: getDb(), storage: await getStorage(), providers: 'unavailable' in providers ? null : providers }, { workspaceId: viewer.workspace.id, userId: viewer.user.id }, captureId);
    return NextResponse.json(r);
  } catch (e) {
    return generationError(e);
  }
}
