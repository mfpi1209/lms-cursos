import type { MindMapNode } from '@lms/course-schema';

/**
 * Geometria do mapa mental RADIAL (o estilo aprovado em `docs/planos/exemplos-mapa-mental.html`): curso no centro,
 * um ramo curvo por módulo, as aulas nas pontas e as ideias-chave como folhas. Função pura, sem DOM e sem React:
 * o mesmo desenho sai no servidor (página de impressão), no navegador (tela e imagem baixada) e nos testes.
 *
 * Os módulos se dividem em dois lados (direita, de cima para baixo; esquerda, de baixo para cima, como os
 * ponteiros do relógio ao contrário), escolhendo o corte que deixa os lados com altura parecida. Cada aula ganha
 * uma faixa vertical do tamanho do seu rótulo (ou do bloco de folhas, no modo aberto), então os rótulos nunca se
 * cruzam, seja qual for a quantidade de módulos e aulas: o desenho cresce para baixo quando precisa.
 *
 * A largura do texto é ESTIMADA por letra (com folga), e não medida: assim a tela e o servidor desenham igual
 * e as caixas cabem o texto mesmo com a fonte de reserva.
 */

export interface RadialLessonInput {
  id: string;
  lessonId?: string;
  label: string;
  ideas: string[];
}
export interface RadialModuleInput {
  id: string;
  label: string;
  lessons: RadialLessonInput[];
}
export interface RadialInput {
  title: string;
  modules: RadialModuleInput[];
}

export type Pt = [number, number];
export type Bezier = [Pt, Pt, Pt, Pt];
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `compact`: tela, folhas só da aula aberta. `open`: imagem e impressão, folhas de todas as aulas. */
export type RadialMode = 'compact' | 'open';

export interface RadialLeaf {
  lines: string[];
  box: Box;
  twig: Bezier;
  /** canto esquerdo do ícone de folha */
  iconX: number;
  textX: number;
  /** linha de base da primeira linha */
  textY: number;
  cy: number;
}

export interface RadialLesson {
  index: number;
  id: string;
  lessonId?: string;
  /** número da aula no curso (1, 2, 3…) */
  num: number;
  label: string;
  ideas: string[];
  moduleIndex: number;
  dir: 1 | -1;
  lines: string[];
  chip: Box;
  node: { x: number; y: number; r: number };
  textX: number;
  textY: number;
  ribbon: Bezier;
  /** borda externa do rótulo (onde nascem os galhos das folhas) */
  outerX: number;
  /** folhas (só no modo aberto; no compacto, use `leavesFor`) */
  leaves: RadialLeaf[];
}

export interface RadialModule {
  index: number;
  id: string;
  label: string;
  dir: 1 | -1;
  eyebrow: string;
  lines: string[];
  pill: Box;
  ribbon: Bezier;
  lessonIndexes: number[];
}

export interface RadialLayout {
  mode: RadialMode;
  width: number;
  height: number;
  cx: number;
  cy: number;
  bodyTop: number;
  header: { x: number; eyebrowY: number; titleY: number; lineH: number; lines: string[]; box: Box };
  center: { r: number; ringR: number; lines: string[]; firstBaseline: number; lineH: number; countY: number; countLabel: string; box: Box };
  modules: RadialModule[];
  lessons: RadialLesson[];
}

/* ------------------------------------------------------------------ */
/* Medidas                                                             */
/* ------------------------------------------------------------------ */

export const RADIAL_WIDTH = 1880;
const CX = RADIAL_WIDTH / 2;
const PILL_OFFSET = 245;
const PILL_TEXT_MAX = 150;
const LESSON_OFFSET = 470;
const LESSON_TEXT_MAX = 200;
const LEAF_OFFSET = 728;
const LEAF_TEXT_MAX = 140;
const LEAF_LH = 17;
const LEAF_GAP = 10;
const CENTER_R = 90;
const RING_R = 104;
const MARGIN_X = 40;
const BOTTOM = 70;

export const RADIAL_FONT = "var(--font-platform), Figtree, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
/** Para o SVG serializado (imagem baixada): sem variáveis CSS. */
export const RADIAL_FONT_STATIC = "Figtree, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

function charUnits(ch: string): number {
  if (ch === ' ') return 0.28;
  if ("iljI.,;:'!|·".includes(ch)) return 0.28;
  if ('ftr()[]-/"'.includes(ch)) return 0.38;
  if ('mwMW'.includes(ch)) return 0.9;
  if (ch >= '0' && ch <= '9') return 0.62;
  if (ch !== ch.toLowerCase()) return 0.72;
  return 0.58;
}

/** Largura estimada (px) de um texto numa linha; `ls` é o espaçamento entre letras. */
export function textWidth(text: string, size: number, weight = 600, ls = 0): number {
  let u = 0;
  for (const ch of text) u += charUnits(ch);
  const wf = weight >= 800 ? 1.08 : weight >= 700 ? 1.05 : weight >= 600 ? 1.02 : 1;
  return u * size * wf + ls * [...text].length;
}

/**
 * Quebra em linhas de até `maxW` px. Palavra maior que a linha é partida; passando de `maxLines`, a última linha
 * termina em reticências. Nenhuma linha devolvida passa de `maxW`.
 */
export function wrapText(text: string, size: number, weight: number, maxW: number, maxLines: number): string[] {
  const fits = (s: string) => textWidth(s, size, weight) <= maxW;
  const words: string[] = [];
  for (const w of text.replace(/\s+/g, ' ').trim().split(' ')) {
    if (!w) continue;
    if (fits(w)) {
      words.push(w);
      continue;
    }
    let cur = '';
    for (const ch of w) {
      if (cur && !fits(cur + ch)) {
        words.push(cur);
        cur = ch;
      } else cur += ch;
    }
    if (cur) words.push(cur);
  }
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (!cur || fits(t)) cur = t;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (!lines.length) return [''];
  if (lines.length <= maxLines) return lines;
  const keep = lines.slice(0, maxLines);
  let rest = lines.slice(maxLines - 1).join(' ');
  while (rest.length > 1 && !fits(`${rest}…`)) rest = rest.slice(0, -1);
  keep[maxLines - 1] = `${rest.trimEnd()}…`;
  return keep;
}

const maxWidth = (lines: string[], size: number, weight: number) => Math.max(0, ...lines.map((l) => textWidth(l, size, weight)));

/* ------------------------------------------------------------------ */
/* Entrada                                                             */
/* ------------------------------------------------------------------ */

/** Do mapa do curso (`mindMapOf`) para a entrada do radial. Módulos sem aulas ficam de fora. */
export function radialInputOf(map: MindMapNode): RadialInput {
  return {
    title: map.label,
    modules: map.children
      .filter((m) => m.children.length > 0)
      .map((m) => ({
        id: m.id,
        label: m.label,
        lessons: m.children.map((l) => ({ id: l.id, ...(l.lessonId ? { lessonId: l.lessonId } : {}), label: l.label, ideas: l.children.map((c) => c.label) })),
      })),
  };
}

/* ------------------------------------------------------------------ */
/* Folhas                                                              */
/* ------------------------------------------------------------------ */

interface LeafItem {
  lines: string[];
  w: number;
  h: number;
}

function leafItems(ideas: readonly string[]): LeafItem[] {
  return ideas.map((t) => {
    const lines = wrapText(t, 13.5, 600, LEAF_TEXT_MAX, 3);
    return { lines, w: maxWidth(lines, 13.5, 600), h: lines.length * LEAF_LH + 14 };
  });
}

function leavesHeight(items: LeafItem[]): number {
  return items.reduce((a, i) => a + i.h, 0) + LEAF_GAP * Math.max(0, items.length - 1);
}

function placeLeaves(lesson: Pick<RadialLesson, 'dir' | 'outerX' | 'node'>, items: LeafItem[], top: number): RadialLeaf[] {
  const dir = lesson.dir;
  const lx = CX + dir * LEAF_OFFSET;
  const ay = lesson.node.y;
  let y = top;
  return items.map((it) => {
    const pw = 10 + 18 + 7 + it.w + 12;
    const x0 = dir > 0 ? lx : lx - pw;
    const cy = y + it.h / 2;
    const near = dir > 0 ? x0 : x0 + pw;
    const leaf: RadialLeaf = {
      lines: it.lines,
      box: { x: x0, y, w: pw, h: it.h },
      twig: [
        [lesson.outerX + dir * 4, ay],
        [lesson.outerX + dir * 50, ay],
        [near - dir * 46, cy],
        [near - dir * 2, cy],
      ],
      iconX: dir > 0 ? x0 + 10 : x0 + pw - 28,
      textX: dir > 0 ? x0 + 10 + 18 + 7 : x0 + pw - 10 - 18 - 7,
      textY: y + 7 + 12.5,
      cy,
    };
    y += it.h + LEAF_GAP;
    return leaf;
  });
}

/** Folhas da aula aberta na tela (modo compacto): centradas na aula, sem sair do desenho nem subir no cabeçalho. */
export function leavesFor(layout: RadialLayout, lessonIndex: number): RadialLeaf[] {
  const lesson = layout.lessons[lessonIndex];
  if (!lesson || !lesson.ideas.length) return [];
  if (layout.mode === 'open') return lesson.leaves;
  const items = leafItems(lesson.ideas);
  const total = leavesHeight(items);
  const minTop = layout.bodyTop - 20;
  const maxTop = layout.height - 24 - total;
  const top = Math.max(minTop, Math.min(maxTop, lesson.node.y - total / 2));
  return placeLeaves(lesson, items, top);
}

/* ------------------------------------------------------------------ */
/* Desenho                                                             */
/* ------------------------------------------------------------------ */

interface LessonDraft {
  input: RadialLessonInput;
  moduleIndex: number;
  num: number;
  lines: string[];
  textW: number;
  chipH: number;
  items: LeafItem[];
  slotH: number;
}

interface ModuleDraft {
  index: number;
  input: RadialModuleInput;
  lessons: LessonDraft[];
  height: number;
  lines: string[];
  eyebrow: string;
  pw: number;
  ph: number;
}

/** Corte dos módulos em dois lados contíguos (os primeiros à direita) com alturas mais parecidas. */
function splitSides(mods: ModuleDraft[]): [ModuleDraft[], ModuleDraft[]] {
  if (mods.length <= 1) return [mods, []];
  let best = 1;
  let bestDiff = Infinity;
  const total = mods.reduce((a, m) => a + m.height, 0);
  let acc = 0;
  for (let k = 1; k < mods.length; k++) {
    acc += mods[k - 1]!.height;
    const diff = Math.abs(acc - (total - acc));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = k;
    }
  }
  return [mods.slice(0, best), mods.slice(best).reverse()];
}

export function radialLayout(input: RadialInput, mode: RadialMode = 'compact'): RadialLayout {
  const lessonGap = mode === 'open' ? 18 : 14;
  const moduleGap = 34;
  const pillGap = 18;

  // cabeçalho
  const eyebrow = 'MAPA MENTAL DO CURSO';
  const titleLines = wrapText(input.title, 26, 800, 900, 2);
  const headerBottom = 84 + (titleLines.length - 1) * 32 + 8;
  const header = {
    x: MARGIN_X,
    eyebrowY: 52,
    titleY: 84,
    lineH: 32,
    lines: titleLines,
    box: { x: MARGIN_X, y: 34, w: Math.max(textWidth(eyebrow, 15, 800, 1.5), maxWidth(titleLines, 26, 800)), h: headerBottom - 34 },
  };
  const bodyTop = Math.max(150, headerBottom + 50);

  // rascunho das aulas e módulos
  let num = 0;
  const mods: ModuleDraft[] = input.modules
    .filter((m) => m.lessons.length > 0)
    .map((m, mi) => {
      const lessons = m.lessons.map((l) => {
        const lines = wrapText(l.label, 15, 600, LESSON_TEXT_MAX, 3);
        const chipH = Math.max(38, lines.length * 19 + 16);
        const items = leafItems(l.ideas);
        const slotH = mode === 'open' ? Math.max(chipH, leavesHeight(items)) : chipH;
        return { input: l, moduleIndex: mi, num: ++num, lines, textW: maxWidth(lines, 15, 600), chipH, items, slotH };
      });
      const lines = wrapText(m.label, 17, 800, PILL_TEXT_MAX, 2);
      const eb = `MÓDULO ${mi + 1}`;
      const pw = Math.max(maxWidth(lines, 17, 800), textWidth(eb, 11, 800, 1.4) + 16) + 40;
      const ph = 16 + 12 + 8 + lines.length * 21 + 12;
      const height = lessons.reduce((a, l) => a + l.slotH, 0) + lessonGap * (lessons.length - 1);
      return { index: mi, input: m, lessons, height, lines, eyebrow: eb, pw, ph };
    });

  const sides = splitSides(mods);
  const natural = (side: ModuleDraft[]) => side.reduce((a, m) => a + m.height, 0) + moduleGap * Math.max(0, side.length - 1);
  const pillsNeed = (side: ModuleDraft[]) => side.reduce((a, m) => a + m.ph, 0) + pillGap * Math.max(0, side.length - 1);
  const bodyMin = mode === 'open' ? 600 : 820;
  const bodyH = Math.max(bodyMin, ...sides.map(natural), ...sides.map(pillsNeed));
  const height = Math.ceil(bodyTop + bodyH + BOTTOM);
  const cy = bodyTop + bodyH / 2;

  const lessons: RadialLesson[] = [];
  const modules: RadialModule[] = [];

  sides.forEach((side, si) => {
    if (!side.length) return;
    const dir: 1 | -1 = si === 0 ? 1 : -1;
    const lessonCount = side.reduce((a, m) => a + m.lessons.length, 0);
    const gaps = lessonCount - 1;
    const extra = bodyH - natural(side);
    const per = gaps > 0 ? Math.min(extra / gaps, 56) : 0;
    let y = bodyTop + (extra - per * gaps) / 2;

    // aulas
    const sideLessons: { draft: LessonDraft; mod: ModuleDraft; ay: number; slotTop: number }[] = [];
    side.forEach((m, k) => {
      if (k) y += moduleGap - lessonGap;
      m.lessons.forEach((l, j) => {
        if (j || k) y += lessonGap + per;
        sideLessons.push({ draft: l, mod: m, ay: y + l.slotH / 2, slotTop: y });
        y += l.slotH;
      });
    });

    // pílulas: perto da média das aulas, puxadas para o centro, sem se encostar
    const pys = side.map((m) => {
      const ys = sideLessons.filter((s) => s.mod === m).map((s) => s.ay);
      const mean = ys.reduce((a, v) => a + v, 0) / ys.length;
      return cy + (mean - cy) * 0.78;
    });
    const minY = (i: number) => bodyTop + side[i]!.ph / 2;
    const maxY = (i: number) => bodyTop + bodyH - side[i]!.ph / 2;
    for (let i = 0; i < pys.length; i++) {
      pys[i] = Math.max(pys[i]!, minY(i));
      if (i) pys[i] = Math.max(pys[i]!, pys[i - 1]! + (side[i - 1]!.ph + side[i]!.ph) / 2 + pillGap);
    }
    for (let i = pys.length - 1; i >= 0; i--) {
      pys[i] = Math.min(pys[i]!, maxY(i));
      if (i < pys.length - 1) pys[i] = Math.min(pys[i]!, pys[i + 1]! - (side[i]!.ph + side[i + 1]!.ph) / 2 - pillGap);
    }

    side.forEach((m, k) => {
      const py = pys[k]!;
      const px = CX + dir * PILL_OFFSET;
      const inner = px - (dir * m.pw) / 2;
      const outer = px + (dir * m.pw) / 2;
      const idxs: number[] = [];
      for (const s of sideLessons.filter((x) => x.mod === m)) {
        const l = s.draft;
        const ay = s.ay;
        const dx = CX + dir * LESSON_OFFSET;
        const x1 = dx - dir * 20;
        const x2 = dx + dir * (26 + l.textW + 16);
        const chip: Box = { x: Math.min(x1, x2), y: ay - l.chipH / 2, w: Math.abs(x2 - x1), h: l.chipH };
        const lesson: RadialLesson = {
          index: 0,
          id: l.input.id,
          ...(l.input.lessonId ? { lessonId: l.input.lessonId } : {}),
          num: l.num,
          label: l.input.label,
          ideas: l.input.ideas,
          moduleIndex: m.index,
          dir,
          lines: l.lines,
          chip,
          node: { x: dx, y: ay, r: 15 },
          textX: dx + dir * 26,
          textY: ay - (l.lines.length * 19) / 2 + 14.5,
          ribbon: [
            [outer - dir * 10, py],
            [outer + dir * 70, py],
            [dx - dir * 100, ay],
            [dx, ay],
          ],
          outerX: dir > 0 ? chip.x + chip.w : chip.x,
          leaves: [],
        };
        if (mode === 'open' && l.items.length) lesson.leaves = placeLeaves(lesson, l.items, s.slotTop + (l.slotH - leavesHeight(l.items)) / 2);
        idxs.push(lessons.length);
        lessons.push(lesson);
      }
      modules.push({
        index: m.index,
        id: m.input.id,
        label: m.input.label,
        dir,
        eyebrow: m.eyebrow,
        lines: m.lines,
        pill: { x: px - m.pw / 2, y: py - m.ph / 2, w: m.pw, h: m.ph },
        ribbon: [
          [CX + dir * 40, cy],
          [CX + dir * 150, cy + (py - cy) * 0.12],
          [inner - dir * 120, py],
          [inner + dir * 12, py],
        ],
        lessonIndexes: idxs,
      });
    });
  });

  // ordem do curso (aula 1, 2, 3…), com o índice final de cada aula
  lessons.sort((a, b) => a.num - b.num);
  lessons.forEach((l, i) => (l.index = i));
  modules.sort((a, b) => a.index - b.index);
  for (const m of modules) m.lessonIndexes = lessons.filter((l) => l.moduleIndex === m.index).map((l) => l.index);

  const centerLines = wrapText(input.title, 24, 800, 140, 3);
  const n = lessons.length;
  return {
    mode,
    width: RADIAL_WIDTH,
    height,
    cx: CX,
    cy,
    bodyTop,
    header,
    center: {
      r: CENTER_R,
      ringR: RING_R,
      lines: centerLines,
      firstBaseline: cy - (centerLines.length * 28) / 2 + 14,
      lineH: 28,
      countY: cy + (centerLines.length * 28) / 2 + 20,
      countLabel: `${n} ${n === 1 ? 'aula' : 'aulas'}`,
      box: { x: CX - RING_R - 2, y: cy - RING_R - 2, w: RING_R * 2 + 4, h: RING_R * 2 + 4 },
    },
    modules,
    lessons,
  };
}

/* ------------------------------------------------------------------ */
/* Curvas                                                              */
/* ------------------------------------------------------------------ */

function bez(P: Bezier, t: number): Pt {
  const u = 1 - t;
  return [
    u * u * u * P[0][0] + 3 * u * u * t * P[1][0] + 3 * u * t * t * P[2][0] + t * t * t * P[3][0],
    u * u * u * P[0][1] + 3 * u * u * t * P[1][1] + 3 * u * t * t * P[2][1] + t * t * t * P[3][1],
  ];
}

function bezD(P: Bezier, t: number): Pt {
  const u = 1 - t;
  return [
    3 * u * u * (P[1][0] - P[0][0]) + 6 * u * t * (P[2][0] - P[1][0]) + 3 * t * t * (P[3][0] - P[2][0]),
    3 * u * u * (P[1][1] - P[0][1]) + 6 * u * t * (P[2][1] - P[1][1]) + 3 * t * t * (P[3][1] - P[2][1]),
  ];
}

/** Faixa que afina de `w0` para `w1` ao longo da curva, desenhada até `prog` (0 a 1). Caminho SVG preenchível. */
export function ribbonPath(P: Bezier, w0: number, w1: number, prog = 1): string {
  if (prog <= 0.001) return '';
  const N = 36;
  const L: Pt[] = [];
  const R: Pt[] = [];
  let lastW = w0 / 2;
  for (let i = 0; i <= N; i++) {
    const t = (i / N) * prog;
    const p = bez(P, t);
    const d = bezD(P, t);
    const len = Math.hypot(d[0], d[1]) || 1;
    const nx = -d[1] / len;
    const ny = d[0] / len;
    const w = (w0 + (w1 - w0) * Math.pow(t, 0.8)) / 2;
    lastW = w;
    L.push([p[0] + nx * w, p[1] + ny * w]);
    R.push([p[0] - nx * w, p[1] - ny * w]);
  }
  const r = (n: number) => n.toFixed(1);
  let d = `M${r(R[0]![0])} ${r(R[0]![1])}A${r(w0 / 2)} ${r(w0 / 2)} 0 0 0 ${r(L[0]![0])} ${r(L[0]![1])}`;
  for (let i = 1; i <= N; i++) d += `L${r(L[i]![0])} ${r(L[i]![1])}`;
  d += `A${r(lastW)} ${r(lastW)} 0 0 0 ${r(R[N]![0])} ${r(R[N]![1])}`;
  for (let i = N - 1; i >= 0; i--) d += `L${r(R[i]![0])} ${r(R[i]![1])}`;
  return `${d}Z`;
}

export const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** Espessuras dos ramos (centro → módulo, módulo → aula, aula → folha), como no protótipo. */
export const RIBBON = { main: [34, 16], sub: [11, 3.5], twig: [4.5, 1.6] } as const;

/** Momento (0 a 1) em que cada parte cresce na animação de abertura. */
export function growTiming(layout: RadialLayout) {
  const center = { t0: 0, t1: 0.1 };
  const order = new Map<number, number>();
  // ordem visual: lado direito de cima para baixo, depois o esquerdo
  [...layout.modules].sort((a, b) => (a.dir === b.dir ? (a.dir > 0 ? a.pill.y - b.pill.y : b.pill.y - a.pill.y) : b.dir - a.dir)).forEach((m, i) => order.set(m.index, i));
  const step = Math.min(0.03, 0.24 / Math.max(1, layout.modules.length));
  const mod = (m: number) => {
    const o = order.get(m) ?? 0;
    return { branch: { t0: 0.02 + o * step, t1: 0.38 + o * step }, pill: { t0: 0.3 + o * step, t1: 0.42 + o * step } };
  };
  const lesson = (l: RadialLesson) => {
    const o = order.get(l.moduleIndex) ?? 0;
    const j = layout.modules.find((m) => m.index === l.moduleIndex)?.lessonIndexes.indexOf(l.index) ?? 0;
    const t0 = 0.38 + o * step + j * Math.min(0.035, 0.2 / Math.max(1, layout.lessons.length / 2));
    return { branch: { t0, t1: t0 + 0.3 }, chip: { t0: t0 + 0.24, t1: t0 + 0.36 } };
  };
  return { center, mod, lesson };
}

/** Caixas que não podem se cruzar (cabeçalho, centro, pílulas, rótulos das aulas e folhas abertas). */
export function radialBoxes(layout: RadialLayout): { kind: string; box: Box }[] {
  return [
    { kind: 'cabeçalho', box: layout.header.box },
    { kind: 'centro', box: layout.center.box },
    ...layout.modules.map((m) => ({ kind: `módulo ${m.index + 1}`, box: m.pill })),
    ...layout.lessons.map((l) => ({ kind: `aula ${l.num}`, box: l.chip })),
    ...layout.lessons.flatMap((l) => l.leaves.map((f, i) => ({ kind: `folha ${l.num}.${i + 1}`, box: f.box }))),
  ];
}

export function boxesOverlap(a: Box, b: Box, gap = 0): boolean {
  return a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
}
