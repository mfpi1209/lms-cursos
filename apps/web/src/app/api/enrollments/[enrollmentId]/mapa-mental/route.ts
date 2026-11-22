import type { ReactElement } from 'react';
import { ImageResponse } from 'next/og';
import { mindMapOf } from '@lms/course-schema';
import { loadMindMapFonts, mindMapImageTree } from '@lms/media/mind-map-image';
import { handleError } from '@/server/http';
import { requireViewer } from '@/server/viewer';
import { mindMapFileName, requireMindMapReader } from '@/server/mind-map';
import { getBrand } from '@/config/brand';

export const runtime = 'nodejs';

/**
 * GET: o mapa mental da matrícula em PNG, para baixar. Só para quem está matriculado nesta versão (matrícula não
 * cancelada) e para a equipe do workspace; os demais recebem 404. A árvore e as fontes (Inter) são as do
 * `@lms/media`; a rasterização é a do `ImageResponse` do Next (satori com resvg em WebAssembly), que roda dentro
 * do servidor web sem o processo auxiliar do resvg nativo que o worker usa.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ enrollmentId: string }> }) {
  try {
    const viewer = await requireViewer();
    const { enrollmentId } = await ctx.params;
    const { course, document } = await requireMindMapReader(viewer, enrollmentId);
    const brand = getBrand(course.workspaceId);
    const { tree, width, height } = mindMapImageTree(mindMapOf(document), { accent: brand.accent, footer: brand.name });
    const fonts = loadMindMapFonts();
    const image = new ImageResponse(tree as unknown as ReactElement, { width, height, ...(fonts.length ? { fonts: fonts.map((f) => ({ name: f.name, data: f.data, weight: f.weight, style: f.style })) } : {}) });
    const png = await image.arrayBuffer();
    return new Response(png, {
      headers: {
        'content-type': 'image/png',
        'content-disposition': `attachment; filename="${mindMapFileName(course.title)}"`,
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    return handleError(e);
  }
}
