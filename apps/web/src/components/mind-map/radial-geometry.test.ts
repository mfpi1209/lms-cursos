import { describe, expect, it } from 'vitest';
import { boxesOverlap, leavesFor, radialBoxes, radialInputOf, radialLayout, ribbonPath, textWidth, wrapText, type Box, type RadialInput, type RadialLayout } from './radial-geometry';
import { MODULE_COLORS, contrastRatio } from './radial-palette';

const WORDS = ['Como', 'reconhecer', 'experiências', 'que', 'entram', 'no', 'currículo', 'ler', 'uma', 'vaga', 'e', 'decidir', 'se', 'candidatar', 'MÁXIMO', 'responsabilidade', 'WWW', 'entrevista', 'próximos', 'passos', 'mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmm'];

/** Texto determinístico de tamanho variado (de uma palavra a umas vinte). */
function phrase(seed: number, min: number, max: number): string {
  const n = min + (seed * 7919) % (max - min + 1);
  return Array.from({ length: n }, (_, i) => WORDS[(seed * 31 + i * 17) % WORDS.length]!).join(' ');
}

/** Curso com `mods` módulos e `lessons` aulas, distribuídas de forma igual ou pesada num módulo só. */
function course(mods: number, lessons: number, shape: 'even' | 'heavy', ideas: boolean): RadialInput {
  const counts = Array.from({ length: mods }, () => 1);
  let left = lessons - mods;
  for (let i = 0; left > 0; i++, left--) counts[shape === 'heavy' ? 0 : i % mods]!++;
  let k = 0;
  return {
    title: phrase(mods * 100 + lessons, 2, 14),
    modules: counts.map((c, mi) => ({
      id: `m${mi}`,
      label: phrase(mi + lessons, 1, 9),
      lessons: Array.from({ length: c }, () => {
        k++;
        return { id: `a${k}`, lessonId: `l${k}`, label: phrase(k + mods, 1, 18), ideas: ideas ? Array.from({ length: 2 + (k % 4) }, (_, i) => phrase(k * 5 + i, 2, 10).slice(0, 60)) : [] };
      }),
    })),
  };
}

function overlaps(layout: RadialLayout, extra: { kind: string; box: Box }[] = []): string[] {
  const all = [...radialBoxes(layout), ...extra];
  const out: string[] = [];
  for (let i = 0; i < all.length; i++) {
    const a = all[i]!;
    if (a.box.x < 0 || a.box.y < 0 || a.box.x + a.box.w > layout.width || a.box.y + a.box.h > layout.height) out.push(`${a.kind} fora do desenho`);
    for (let j = i + 1; j < all.length; j++) if (boxesOverlap(a.box, all[j]!.box)) out.push(`${a.kind} × ${all[j]!.kind}`);
  }
  return out;
}

describe('radialLayout: rótulos sem sobreposição', () => {
  it('de 1 a 8 módulos e de 1 a 40 aulas, nos modos compacto e aberto', () => {
    let checked = 0;
    for (let mods = 1; mods <= 8; mods++) {
      for (let lessons = mods; lessons <= 40; lessons++) {
        for (const shape of ['even', 'heavy'] as const) {
          for (const ideas of [true, false]) {
            const input = course(mods, lessons, shape, ideas);
            const compact = radialLayout(input, 'compact');
            expect(compact.lessons).toHaveLength(lessons);
            expect(compact.modules).toHaveLength(mods);
            expect(overlaps(compact), `${mods} módulos, ${lessons} aulas (${shape}, compacto)`).toEqual([]);
            // folhas de cada aula aberta, uma por vez
            for (const l of compact.lessons) {
              const leaves = leavesFor(compact, l.index).map((f, i) => ({ kind: `folha aberta ${l.num}.${i + 1}`, box: f.box }));
              expect(leaves.length).toBe(ideas ? l.ideas.length : 0);
              if (leaves.length) expect(overlaps(compact, leaves), `${mods}/${lessons} aula ${l.num} aberta`).toEqual([]);
            }
            const open = radialLayout(input, 'open');
            expect(overlaps(open), `${mods} módulos, ${lessons} aulas (${shape}, aberto)`).toEqual([]);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(1000);
  });

  it('numera as aulas na ordem do curso e põe os primeiros módulos à direita', () => {
    const l = radialLayout(course(4, 13, 'even', true));
    expect(l.lessons.map((x) => x.num)).toEqual(Array.from({ length: 13 }, (_, i) => i + 1));
    expect(l.modules[0]!.dir).toBe(1);
    expect(l.modules[3]!.dir).toBe(-1);
    // o lado direito desce na ordem das aulas
    const right = l.lessons.filter((x) => x.dir === 1);
    expect(right.map((x) => x.node.y)).toEqual([...right.map((x) => x.node.y)].sort((a, b) => a - b));
  });

  it('modo aberto traz as folhas de todas as aulas; o compacto, nenhuma', () => {
    const input = course(3, 9, 'even', true);
    expect(radialLayout(input, 'open').lessons.every((x) => x.leaves.length === x.ideas.length)).toBe(true);
    expect(radialLayout(input, 'compact').lessons.every((x) => x.leaves.length === 0)).toBe(true);
  });

  it('curso sem ideias-chave: aula aberta não tem folhas', () => {
    const l = radialLayout(course(2, 5, 'even', false));
    expect(leavesFor(l, 0)).toEqual([]);
  });
});

describe('texto', () => {
  it('quebra sem passar da largura e corta com reticências', () => {
    const lines = wrapText(phrase(3, 30, 30), 15, 600, 200, 3);
    expect(lines.length).toBeLessThanOrEqual(3);
    expect(lines.at(-1)!.endsWith('…')).toBe(true);
    for (const s of lines) expect(textWidth(s, 15, 600)).toBeLessThanOrEqual(200);
    for (const s of wrapText('m'.repeat(80), 15, 600, 200, 9)) expect(textWidth(s, 15, 600)).toBeLessThanOrEqual(200);
  });
});

describe('radialInputOf', () => {
  it('leva módulos, aulas e ideias do mapa do curso; módulo vazio fica de fora', () => {
    const input = radialInputOf({
      id: 'raiz',
      label: 'Curso',
      children: [
        { id: 'm:1', label: 'Um', children: [{ id: 'a:x', label: 'Aula X', lessonId: 'x', children: [{ id: 'a:x:1', label: 'Ideia', lessonId: 'x', children: [] }] }] },
        { id: 'm:2', label: 'Vazio', children: [] },
      ],
    });
    expect(input).toEqual({ title: 'Curso', modules: [{ id: 'm:1', label: 'Um', lessons: [{ id: 'a:x', lessonId: 'x', label: 'Aula X', ideas: ['Ideia'] }] }] });
  });
});

describe('ribbonPath', () => {
  it('fecha o caminho e some com progresso zero', () => {
    const P = [[0, 0], [50, 0], [100, 50], [150, 50]] as [[number, number], [number, number], [number, number], [number, number]];
    expect(ribbonPath(P, 10, 2)).toMatch(/^M.*Z$/);
    expect(ribbonPath(P, 10, 2, 0)).toBe('');
  });
});

describe('cores dos módulos', () => {
  const light = ['#ffffff', '#f4f7fa', '#eef1f6', '#f4f6f9', '#eef1f5'];
  const dark = ['#111c2e', '#16233a', '#0b1424', '#1d1e4c', '#26285c', '#12132f'];
  it('texto sobre o ramo e texto colorido no tema claro e no escuro passam de 4,5:1', () => {
    for (const c of MODULE_COLORS) {
      expect(contrastRatio(c.fill, c.on), `${c.fill} / ${c.on}`).toBeGreaterThanOrEqual(4.5);
      for (const bg of light) expect(contrastRatio(c.inkLight, bg), `${c.inkLight} em ${bg}`).toBeGreaterThanOrEqual(4.5);
      for (const bg of dark) expect(contrastRatio(c.inkDark, bg), `${c.inkDark} em ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
