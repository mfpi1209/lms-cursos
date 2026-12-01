import { getDb, media } from '@lms/db';
import { publishedPodcastOf } from '@lms/course-schema';
import { handleError } from '@/server/http';
import { HttpError, requireViewer } from '@/server/viewer';
import { podcastFileName, requirePodcastListener, streamAudioAsset } from '@/server/podcast';

export const runtime = 'nodejs';

/**
 * GET: o MP3 do podcast da versão do curso desta matrícula, com Range (o player busca a posição); `?download=1`
 * baixa como anexo. Só a própria matrícula (não cancelada) e a equipe do workspace; os demais recebem 404. Sem
 * podcast na versão (desligado, sem áudio ou com áudio desatualizado): 404.
 */
export async function GET(req: Request, ctx: { params: Promise<{ enrollmentId: string }> }) {
  try {
    const viewer = await requireViewer();
    const { enrollmentId } = await ctx.params;
    const { course, document } = await requirePodcastListener(viewer, enrollmentId);
    const published = publishedPodcastOf(document);
    if (!published) throw new HttpError(404, 'Este curso não tem podcast');
    const asset = await media.getAsset(getDb(), published.audio.assetId);
    if (!asset || asset.workspaceId !== course.workspaceId) throw new HttpError(404, 'Áudio não encontrado');
    const download = new URL(req.url).searchParams.get('download') === '1';
    return await streamAudioAsset(req, asset, { fileName: podcastFileName(course.title), download });
  } catch (e) {
    return handleError(e);
  }
}
