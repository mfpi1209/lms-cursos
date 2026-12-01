import { NextResponse } from 'next/server';
import { DomainError, getDb, presenterCaptures } from '@lms/db';
import { getStorage } from '@lms/media';
import { handleError, route } from '@/server/http';
import { requireEditor } from '@/server/viewer';
import { ffmpegProber } from '@/server/media-probe';
import { CAPTURE_REQUEST_MAX_BYTES, captureDto, readCaptureForm, saveCapture } from '@/server/presenter-capture';

export const runtime = 'nodejs';

/** Apresentadores reais capturados no workspace. Só quem edita (os arquivos são rosto e voz de uma pessoa). */
export async function GET() {
  return route(async () => {
    const viewer = await requireEditor();
    return { captures: (await presenterCaptures.listCaptures(getDb(), viewer.workspace.id)).map(captureDto) };
  });
}

/**
 * Captura de apresentador real (multipart): `name`, `photo` × 3–6 com `pose` na mesma ordem, `voice`, e a autorização
 * (`consentAccepted=true`, `consentName`, `consentMode`, `termVersion`). Sem o aceite nada é guardado.
 * NÃO chama HeyGen nem ElevenLabs e não custa nada: o apresentador fica "aguardando geração".
 */
export async function POST(req: Request) {
  try {
    const viewer = await requireEditor();
    const declared = Number(req.headers.get('content-length') ?? 0);
    if (declared > CAPTURE_REQUEST_MAX_BYTES) throw new DomainError('VALIDATION', 'Envio grande demais. Cada foto pode ter até 5 MB e cada gravação de voz até 10 MB.');
    const form = await req.formData().catch(() => null);
    if (!form) throw new DomainError('VALIDATION', 'Envie as fotos e a voz num formulário (multipart).');
    const upload = await readCaptureForm(form);
    const capture = await saveCapture({ db: getDb(), storage: await getStorage(), prober: ffmpegProber }, { workspaceId: viewer.workspace.id, userId: viewer.user.id }, upload);
    return NextResponse.json({ capture: captureDto(capture) }, { status: 201 });
  } catch (e) {
    return handleError(e);
  }
}
