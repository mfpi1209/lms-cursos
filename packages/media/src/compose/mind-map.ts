import satori from 'satori';
import { rasterizeSvg } from './raster';
import { loadSlideFonts } from './slides';
import { mindMapImageTree, type MindMapImageNode, type MindMapImageOptions } from '../mind-map-image';

/**
 * PNG do mapa mental do curso (satori -> SVG -> resvg isolado num processo filho), com a fonte Inter dos cartões.
 * Para o worker e para os testes; a web desenha a mesma árvore (`mindMapImageTree`) com o `ImageResponse` do Next.
 */
export async function renderMindMapPng(map: MindMapImageNode, opts: MindMapImageOptions = {}): Promise<{ png: Uint8Array; width: number; height: number }> {
  const { tree, width, height } = mindMapImageTree(map, opts);
  const svg = await satori(tree as never, { width, height, fonts: loadSlideFonts() });
  const r = await rasterizeSvg(svg, { background: '#F4F7FA' });
  return { png: r.png, width: r.width, height: r.height };
}
