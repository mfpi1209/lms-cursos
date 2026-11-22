import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { MindMapNode } from '@lms/course-schema';
import { boxesOverlap, radialInputOf, radialLayout } from './radial-geometry';
import { MindMapRadialSvg } from './mind-map-radial-svg';

const map: MindMapNode = {
  id: 'raiz',
  label: 'Minha primeira vaga',
  children: [
    { id: 'm:1', label: 'Descubra o que você tem', children: [
      { id: 'a:l1', label: 'Como reconhecer experiências', lessonId: 'l1', children: [{ id: 'a:l1:1', label: 'Escola, família e bairro contam', lessonId: 'l1', children: [] }] },
      { id: 'a:l2', label: 'Como ler uma vaga', lessonId: 'l2', children: [] },
    ] },
    { id: 'm:2', label: 'Arrase na entrevista', children: [{ id: 'a:l3', label: 'Fale sobre você', lessonId: 'l3', children: [] }] },
  ],
};

describe('MindMapRadialSvg', () => {
  it('versão aberta em folha branca traz todas as ideias, sem variáveis CSS', () => {
    const html = renderToStaticMarkup(createElement(MindMapRadialSvg, { layout: radialLayout(radialInputOf(map), 'open'), palette: 'paper' }));
    expect(html.startsWith('<svg')).toBe(true);
    expect(html).toContain('bairro contam');
    expect(html).toContain('MÓDULO 2');
    expect(html).not.toContain('var(--');
    expect(html).toContain('role="img"');
  });

  it('marca progresso com forma: feita leva o traço do visto, a fazer leva o número', () => {
    const html = renderToStaticMarkup(createElement(MindMapRadialSvg, { layout: radialLayout(radialInputOf(map)), progress: { l1: 'done', l2: 'current', l3: 'todo' }, decorative: true }));
    expect(html).toContain('l4.2 4.2 8.6-9');
    expect(html).toContain('mm-halo');
    expect(html).toContain('aria-hidden="true"');
  });

  it('detector de sobreposição pega caixas que se cruzam', () => {
    expect(boxesOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 })).toBe(true);
    expect(boxesOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 })).toBe(false);
  });
});
