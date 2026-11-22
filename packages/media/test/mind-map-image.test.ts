import { describe, expect, it } from 'vitest';
import { renderMindMapPng } from '../src/compose/mind-map';
import { clampLabel, loadMindMapFonts, mindMapImageSize, mindMapImageTree, type MindMapImageNode } from '../src/mind-map-image';

const map: MindMapImageNode = {
  label: 'Entrevista de emprego: como se preparar e se apresentar bem',
  children: [
    { label: 'Antes da entrevista', children: [
      { label: 'Pesquisar a empresa', children: [{ label: 'Ler o site da empresa', children: [] }, { label: 'Ver as vagas abertas', children: [] }, { label: 'Anotar duas perguntas para o fim', children: [] }] },
      { label: 'Preparar respostas', children: [] },
    ] },
    { label: 'Na entrevista', children: [{ label: 'Falar de você com uma história curta e um resultado concreto', children: [{ label: 'Contar um desafio resolvido', children: [] }, { label: 'Treinar em voz alta antes', children: [] }] }] },
  ],
};

describe('mapa mental em imagem', () => {
  it('a altura cresce com as ideias e a largura é fixa', () => {
    const small = mindMapImageSize({ label: 'Curso', children: [{ label: 'M', children: [{ label: 'A', children: [] }] }] });
    const big = mindMapImageSize(map);
    expect(small.width).toBe(1600);
    expect(big.height).toBeGreaterThan(small.height);
    expect(mindMapImageTree(map).height).toBe(big.height);
  });

  it('corta rótulos longos na palavra', () => {
    expect(clampLabel('uma frase bem comprida que passa do limite', 20)).toBe('uma frase bem…');
    expect(clampLabel('curta', 20)).toBe('curta');
  });

  it('acha as fontes Inter no disco', () => {
    expect(loadMindMapFonts().length).toBeGreaterThan(0);
  });

  it('rasteriza em PNG com satori e resvg', async () => {
    const r = await renderMindMapPng(map, { footer: 'Plataforma' });
    expect(Buffer.from(r.png.slice(0, 8)).toString('hex')).toBe('89504e470d0a1a0a');
    expect(r.width).toBe(1600);
    expect(r.height).toBe(mindMapImageSize(map).height);
  }, 30_000);
});
