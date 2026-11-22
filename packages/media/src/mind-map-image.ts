import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Desenho do mapa mental do curso em imagem (árvore da esquerda para a direita: curso, módulos, aulas e ideias),
 * como árvore de elementos do satori. Este arquivo NÃO importa o satori nem o resvg: devolve só a árvore e as
 * medidas, para quem rasteriza escolher como (o worker usa `renderMindMapPng` em `@lms/media/compose`; a web
 * usa o `ImageResponse` do Next, que é o mesmo satori com resvg em WebAssembly). Exposto em
 * `@lms/media/mind-map-image`.
 *
 * As alturas são calculadas aqui (o satori precisa da altura da imagem antes de desenhar): rótulos são cortados
 * no limite de linhas de cada caixa, sem reticências fora do lugar.
 */
export interface MindMapImageNode {
  label: string;
  children: MindMapImageNode[];
}

export interface MindMapImageOptions {
  /** cor de destaque (#rrggbb); padrão laranja da marca */
  accent?: string;
  /** texto curto que fecha a linha de resumo do cabeçalho (ex.: nome da plataforma) */
  footer?: string;
}

interface El {
  type: string;
  props: { style?: Record<string, unknown>; children?: El | string | Array<El | string | null> | null };
}

const W = 1600;
const PAD = 64;
const HEADER_H = 168;
const FOOTER_H = 56;
const MODULE_W = 330;
const LESSON_W = 430;
const GAP = 44;
const IDEAS_W = W - PAD * 2 - MODULE_W - LESSON_W - GAP * 2;
const IDEA_H = 36;
const LESSON_H = 80;
const LESSON_GAP = 14;
const MODULE_MIN_H = 150;
const MODULE_GAP = 30;

const NAVY = '#1D1E4C';
const MUTED = '#4a4d6e';
const LINE = '#cdd2e1';
const BG = '#F4F7FA';

/** Corta no último espaço antes do limite e fecha com reticências. */
export function clampLabel(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s.,;:–—-]+$/, '')}…`;
}

const h = (type: string, style: Record<string, unknown>, children?: El['props']['children']): El => ({ type, props: { style, children: children ?? null } });

function lessonBlockHeight(lesson: MindMapImageNode): number {
  return Math.max(LESSON_H, lesson.children.length * IDEA_H);
}

function moduleBlockHeight(mod: MindMapImageNode): number {
  const lessons = mod.children.reduce((a, l) => a + lessonBlockHeight(l), 0) + Math.max(0, mod.children.length - 1) * LESSON_GAP;
  return Math.max(MODULE_MIN_H, lessons);
}

/** Altura da imagem para o mapa (largura fixa de 1600 px). */
export function mindMapImageSize(map: MindMapImageNode): { width: number; height: number } {
  const body = map.children.reduce((a, m) => a + moduleBlockHeight(m), 0) + Math.max(0, map.children.length - 1) * MODULE_GAP;
  return { width: W, height: PAD + HEADER_H + Math.max(body, 120) + FOOTER_H + PAD };
}

/** Árvore de elementos do satori e medidas da imagem. */
export function mindMapImageTree(map: MindMapImageNode, opts: MindMapImageOptions = {}): { tree: El; width: number; height: number } {
  const accent = opts.accent && /^#[0-9a-f]{6}$/i.test(opts.accent) ? opts.accent : '#FF7A08';
  const { width, height } = mindMapImageSize(map);
  const lessonCount = map.children.reduce((a, m) => a + m.children.length, 0);

  const idea = (i: MindMapImageNode) =>
    h('div', { display: 'flex', alignItems: 'center', height: IDEA_H, width: IDEAS_W }, [
      h('div', { display: 'flex', width: 22, height: 3, background: LINE, flexShrink: 0 }),
      h('div', { display: 'flex', width: 10, height: 10, borderRadius: 5, background: accent, marginLeft: 4, marginRight: 12, flexShrink: 0 }),
      h('div', { display: 'flex', fontSize: 18, lineHeight: 1.2, color: MUTED, whiteSpace: 'nowrap', width: IDEAS_W - 48 }, clampLabel(i.label, 64)),
    ]);

  const lesson = (l: MindMapImageNode) => {
    const blockH = lessonBlockHeight(l);
    return h('div', { display: 'flex', flexDirection: 'row', alignItems: 'center', height: blockH }, [
      h('div', { display: 'flex', width: 26, height: 3, background: LINE, flexShrink: 0 }),
      h('div', { display: 'flex', alignItems: 'center', width: LESSON_W - 26, height: LESSON_H, padding: '0 18px', background: '#ffffff', border: `2px solid ${LINE}`, borderRadius: 14, fontSize: 20, fontWeight: 600, lineHeight: 1.25, color: NAVY }, clampLabel(l.label, 66)),
      l.children.length
        ? h('div', { display: 'flex', flexDirection: 'column', justifyContent: 'center', marginLeft: GAP - 22, paddingLeft: 0, borderLeft: `3px solid ${LINE}`, height: Math.max(IDEA_H, l.children.length * IDEA_H - 8) }, l.children.map(idea))
        : null,
    ]);
  };

  const mod = (m: MindMapImageNode, index: number) => {
    const blockH = moduleBlockHeight(m);
    return h('div', { display: 'flex', flexDirection: 'row', alignItems: 'center', height: blockH }, [
      h('div', { display: 'flex', flexDirection: 'column', justifyContent: 'center', width: MODULE_W, height: Math.min(blockH, Math.max(MODULE_MIN_H, 150)), padding: '0 22px', background: NAVY, borderRadius: 18, flexShrink: 0 }, [
        h('div', { display: 'flex', fontSize: 15, fontWeight: 700, color: accent, letterSpacing: 1 }, `MÓDULO ${index}`),
        h('div', { display: 'flex', marginTop: 6, fontSize: 22, fontWeight: 700, lineHeight: 1.25, color: '#ffffff' }, clampLabel(m.label, 80)),
      ]),
      h('div', { display: 'flex', width: GAP - 26, height: 3, background: LINE, flexShrink: 0 }),
      h('div', { display: 'flex', flexDirection: 'column', justifyContent: 'center', borderLeft: `3px solid ${LINE}`, height: blockH }, m.children.map((l, i) => h('div', { display: 'flex', marginTop: i === 0 ? 0 : LESSON_GAP }, [lesson(l)]))),
    ]);
  };

  const tree = h('div', { display: 'flex', flexDirection: 'column', width, height, padding: PAD, background: BG, fontFamily: 'Inter', color: NAVY }, [
    h('div', { display: 'flex', flexDirection: 'column', height: HEADER_H }, [
      h('div', { display: 'flex', fontSize: 18, fontWeight: 700, color: MUTED, letterSpacing: 1 }, 'MAPA MENTAL DO CURSO'),
      h('div', { display: 'flex', marginTop: 10, fontSize: 42, fontWeight: 800, lineHeight: 1.12, color: NAVY, maxHeight: 96 }, clampLabel(map.label, 110)),
      h('div', { display: 'flex', marginTop: 10, fontSize: 18, color: MUTED }, [`${map.children.length} ${map.children.length === 1 ? 'módulo' : 'módulos'}`, `${lessonCount} ${lessonCount === 1 ? 'aula' : 'aulas'}`, opts.footer?.trim()].filter(Boolean).join(' · ')),
    ]),
    h('div', { display: 'flex', flexDirection: 'column', flexGrow: 1 }, map.children.map((m, i) => h('div', { display: 'flex', marginTop: i === 0 ? 0 : MODULE_GAP }, [mod(m, i + 1)]))),
    h('div', { display: 'flex', height: FOOTER_H, flexShrink: 0 }),
  ]);
  return { tree, width, height };
}

export interface MindMapFont {
  name: string;
  data: Buffer;
  weight: 400 | 600 | 700 | 800;
  style: 'normal';
}

let fontCache: MindMapFont[] | null = null;

/**
 * Fontes Inter (OFL) do `@fontsource/inter`, as mesmas dos cartões e letreiros (`loadSlideFonts`), achadas por
 * caminho no disco: funciona no worker, nos testes e dentro do servidor do Next (onde `require.resolve` não
 * devolve caminho). `SLIDE_FONT_PATH` (+ `SLIDE_FONT_BOLD_PATH`) tem prioridade. Sem nenhuma, devolve lista vazia
 * e quem desenha usa a fonte padrão dele.
 */
export function loadMindMapFonts(): MindMapFont[] {
  if (fontCache) return fontCache;
  const env = process.env.SLIDE_FONT_PATH;
  if (env && existsSync(env)) {
    const regular = readFileSync(env);
    const boldPath = process.env.SLIDE_FONT_BOLD_PATH;
    const bold = boldPath && existsSync(boldPath) ? readFileSync(boldPath) : regular;
    fontCache = [
      { name: 'Inter', data: regular, weight: 400, style: 'normal' },
      { name: 'Inter', data: bold, weight: 600, style: 'normal' },
      { name: 'Inter', data: bold, weight: 700, style: 'normal' },
      { name: 'Inter', data: bold, weight: 800, style: 'normal' },
    ];
    return fontCache;
  }
  const cwd = process.cwd();
  const dirs = [
    path.join(cwd, 'node_modules/@fontsource/inter/files'),
    path.join(cwd, 'packages/media/node_modules/@fontsource/inter/files'),
    path.join(cwd, '../../packages/media/node_modules/@fontsource/inter/files'),
    path.join(cwd, '../media/node_modules/@fontsource/inter/files'),
    path.join(cwd, 'node_modules/.pnpm/node_modules/@fontsource/inter/files'),
    path.join(cwd, '../../node_modules/.pnpm/node_modules/@fontsource/inter/files'),
  ];
  const dir = dirs.find((d) => existsSync(path.join(d, 'inter-latin-400-normal.woff')));
  if (!dir) return (fontCache = []);
  const out: MindMapFont[] = [];
  for (const weight of [400, 600, 700, 800] as const) {
    for (const subset of ['latin', 'latin-ext']) {
      const file = path.join(dir, `inter-${subset}-${weight}-normal.woff`);
      if (existsSync(file)) out.push({ name: 'Inter', data: readFileSync(file), weight, style: 'normal' });
    }
  }
  return (fontCache = out);
}
