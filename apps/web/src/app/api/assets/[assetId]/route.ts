import { Readable } from 'node:stream';
import { getDb, media, identity, submissions, materials } from '@lms/db';
import { getStorage } from '@lms/media';
import { handleError } from '@/server/http';
import { HttpError, requireViewer } from '@/server/viewer';

export const runtime = 'nodejs';

/**
 * Entrega de mídia com suporte a Range (seek de vídeo/áudio); sem Range, o
 * arquivo inteiro (é assim que `<track>` busca legendas .vtt). Qualquer
 * membro autenticado do workspace do asset pode ler (alunos precisam ver as
 * cenas); o arquivo nunca é servido por URL pública sem sessão.
 *
 * Documentos (`document`) são só da equipe, com duas exceções: legendas (texto que acompanha o vídeo) e o arquivo de
 * uma ENTREGA de tarefa, que o aluno que o enviou também lê (`submissions.isOwnTaskFile`: enviado por ele, pela rota de
 * entrega). Outro aluno recebe 404, como se o arquivo não existisse.
 *
 * Fotos e voz de apresentador real (`metadata.presenterCapture`) são só de quem edita (`admin`, `author`), sem cache.
 * Áudio do podcast do curso (`metadata.coursePodcast`) é só da equipe aqui; o aluno usa `/api/enrollments/{id}/podcast`.
 * Arquivos do podcast em vídeo (`metadata.coursePodcastVideo`) também são só da equipe.
 */
export async function GET(req: Request, ctx: { params: Promise<{ assetId: string }> }) {
  try {
    const viewer = await requireViewer();
    const { assetId } = await ctx.params;
    const asset = await media.getAsset(getDb(), assetId);
    if (!asset || asset.workspaceId !== viewer.workspace.id) throw new HttpError(404, 'Mídia não encontrada');
    // Legendas (WebVTT) são texto pequeno que o aluno precisa ler junto do vídeo; outros documentos só para a equipe.
    const isCaptions = /^text\/vtt\b/i.test(asset.mimeType);
    const taskFile = !!asset.metadata?.taskUpload;
    // material de apoio (PDF do curso): quem tem matrícula numa versão que lista o arquivo (materials.materialReadableBy)
    const material = materials.isCourseMaterialAsset(asset);
    if (asset.kind === 'document' && !isCaptions && !identity.isStaff(viewer.role) && !submissions.isOwnTaskFile(asset, viewer.user.id)) {
      const ok = material && (await materials.materialReadableBy(getDb(), { assetId: asset.id, courseId: asset.metadata!.courseMaterial!.courseId, userId: viewer.user.id }));
      if (!ok) throw new HttpError(404, 'Mídia não encontrada');
    }
    // podcast do curso: só a equipe por aqui; o aluno ouve pela rota da matrícula (mesma regra dos materiais)
    if (asset.metadata?.coursePodcast && !identity.isStaff(viewer.role)) throw new HttpError(404, 'Mídia não encontrada');
    // podcast em vídeo (áudio-mestre, tomadas, prévia, episódio e legenda): por enquanto só a equipe, mesma regra
    if (asset.metadata?.coursePodcastVideo && !identity.isStaff(viewer.role)) throw new HttpError(404, 'Mídia não encontrada');
    // foto ou voz de apresentador real (dado pessoal sensível): só quem edita no workspace; para os demais, não existe
    const capture = !!asset.metadata?.presenterCapture;
    if (capture && !identity.canEdit(viewer.role)) throw new HttpError(404, 'Mídia não encontrada');
    const download = new URL(req.url).searchParams.get('download') === '1';
    const storage = await getStorage();
    if (storage.provider !== asset.storageProvider) throw new HttpError(500, 'Storage do asset indisponível neste ambiente');
    const info = await storage.head(asset.storageKey);
    if (!info) throw new HttpError(404, 'Arquivo não encontrado no storage');
    const size = info.sizeBytes;
    const headers = new Headers({
      'content-type': isCaptions ? 'text/vtt; charset=utf-8' : asset.mimeType,
      'accept-ranges': 'bytes',
      // arquivo de entrega (enviado por aluno): sem cache; PDF sempre como download (nunca aberto dentro da plataforma)
      'cache-control': taskFile || capture ? 'private, no-store' : 'private, max-age=3600',
      'x-content-type-options': 'nosniff',
      'content-disposition': taskFile && asset.mimeType === 'application/pdf' ? `attachment; filename="entrega-${asset.id}.pdf"` : contentDisposition(asset, download),
    });
    if (taskFile) headers.set('content-security-policy', "default-src 'none'; sandbox");
    const rangeHeader = req.headers.get('range');
    const m = rangeHeader && /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (m) {
      let start = m[1] ? Number(m[1]) : NaN;
      let end = m[2] ? Number(m[2]) : size - 1;
      if (Number.isNaN(start)) {
        start = Math.max(0, size - Number(m[2]));
        end = size - 1;
      }
      if (start >= size || end < start) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
      end = Math.min(end, size - 1);
      headers.set('content-range', `bytes ${start}-${end}/${size}`);
      headers.set('content-length', String(end - start + 1));
      const stream = Readable.toWeb(storage.getStream(asset.storageKey, { start, end })) as ReadableStream;
      return new Response(stream, { status: 206, headers });
    }
    headers.set('content-length', String(size));
    const stream = Readable.toWeb(storage.getStream(asset.storageKey)) as ReadableStream;
    return new Response(stream, { status: 200, headers });
  } catch (e) {
    return handleError(e);
  }
}

/** Nome do arquivo no download: o nome original (material de apoio: "checklist-perfil.pdf"), sem caracteres de controle. */
function contentDisposition(asset: { id: string; originalName: string | null; mimeType: string }, download: boolean): string {
  const ext = asset.mimeType === 'application/pdf' ? '.pdf' : asset.mimeType === 'image/png' ? '.png' : asset.mimeType === 'image/jpeg' ? '.jpg' : '';
  const raw = (asset.originalName ?? '').replace(/[\x00-\x1f"\\/]/g, '').trim() || `${asset.id}${ext}`;
  const ascii = raw.normalize('NFD').replace(/[^\x20-\x7e]/g, '');
  const type = download ? 'attachment' : 'inline';
  return `${type}; filename="${ascii || asset.id + ext}"; filename*=UTF-8''${encodeURIComponent(raw)}`;
}
