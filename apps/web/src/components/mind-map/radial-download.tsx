'use client';

import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Download } from 'lucide-react';
import type { MindMapNode } from '@lms/course-schema';
import { radialInputOf, radialLayout } from './radial-geometry';
import { MindMapRadialSvg } from './mind-map-radial-svg';

/**
 * Imagem PNG do mapa radial ABERTO (todas as ideias-chave à vista, cores de folha branca), gerada no navegador a
 * partir do mesmo SVG da tela, como no protótipo. O SVG vai para um <img> e dali para um <canvas>; a fonte é a do
 * sistema (o <img> não carrega fontes da página), e as caixas já têm folga para isso.
 */
export async function radialPngBlob(map: MindMapNode): Promise<Blob> {
  const layout = radialLayout(radialInputOf(map), 'open');
  const host = document.createElement('div');
  const root = createRoot(host);
  flushSync(() => root.render(<MindMapRadialSvg layout={layout} palette="paper" idPrefix="mm-png" />));
  const svgText = host.innerHTML;
  root.unmount();
  if (!svgText.startsWith('<svg')) throw new Error('svg');

  const { width: w, height: h } = layout;
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error('svg'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`;
  });
  // até 2x, sem passar dos limites de tela dos navegadores (lado de 8000 px e uns 16 milhões de pixels)
  const scale = Math.min(2, 8000 / Math.max(w, h), Math.sqrt(16_000_000 / (w * h)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const g = canvas.getContext('2d');
  if (!g) throw new Error('canvas');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.drawImage(img, 0, 0, w, h);
  return new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('blob'))), 'image/png'));
}

/** Nome do arquivo: "mapa-mental-" + título em minúsculas, sem acentos e com hífens (o mesmo padrão da rota). */
export function radialFileName(title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return `mapa-mental${slug ? `-${slug}` : ''}.png`;
}

/**
 * Botão "Baixar imagem": gera o PNG do radial aberto no navegador. Se o navegador não conseguir (sem canvas, SVG
 * bloqueado), baixa a imagem do servidor (`fallbackHref`, a árvore de antes).
 */
export function RadialDownloadButton({ map, fallbackHref, className }: { map: MindMapNode; fallbackHref: string; className?: string }) {
  const [busy, setBusy] = React.useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const blob = await radialPngBlob(map);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = radialFileName(map.label);
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
      }, 1500);
    } catch {
      window.location.href = fallbackHref;
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" onClick={() => void run()} aria-busy={busy || undefined} disabled={busy} className={className} data-testid="mind-map-download">
      <Download className="size-4" aria-hidden="true" />
      {busy ? 'Gerando imagem…' : 'Baixar imagem'}
      <span className="sr-only"> do mapa mental (PNG)</span>
    </button>
  );
}
