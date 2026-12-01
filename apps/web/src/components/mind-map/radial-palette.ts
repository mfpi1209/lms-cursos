/**
 * Cores dos módulos do mapa mental (radial e trilha). A mesma ordem do protótipo aprovado: laranja, azul, verde-água
 * e magenta, e mais quatro para cursos de até oito módulos (do nono em diante, repete).
 *
 * Cada cor tem: `fill` (preenchimento do ramo, da pílula e do nó), `on` (texto sobre o preenchimento, ≥ 4,5:1),
 * `inkLight` e `inkDark` (a cor como TEXTO sobre a superfície do tema claro e do escuro, ≥ 4,5:1). Os contrastes
 * são conferidos em `radial-geometry.test.ts`.
 */
export interface ModuleColor {
  fill: string;
  on: string;
  inkLight: string;
  inkDark: string;
}

export const MODULE_COLORS: readonly ModuleColor[] = [
  { fill: '#FF7A08', on: '#1D1E4C', inkLight: '#A84C00', inkDark: '#FFB070' },
  { fill: '#4361EE', on: '#FFFFFF', inkLight: '#2C3FB8', inkDark: '#A9B8FF' },
  { fill: '#14A38B', on: '#1D1E4C', inkLight: '#0A6B5B', inkDark: '#6FDCC8' },
  { fill: '#C2255C', on: '#FFFFFF', inkLight: '#A01D4C', inkDark: '#F59AB9' },
  { fill: '#7048E8', on: '#FFFFFF', inkLight: '#5A35C9', inkDark: '#C4B2FF' },
  { fill: '#F2B705', on: '#1D1E4C', inkLight: '#7A5A00', inkDark: '#FFD666' },
  { fill: '#2F9E44', on: '#1D1E4C', inkLight: '#1F6E30', inkDark: '#8CE09C' },
  { fill: '#1971C2', on: '#FFFFFF', inkLight: '#135A9A', inkDark: '#8EC5FF' },
];

export function moduleColor(index: number): ModuleColor {
  return MODULE_COLORS[((index % MODULE_COLORS.length) + MODULE_COLORS.length) % MODULE_COLORS.length]!;
}

/**
 * Tintas usadas pelo desenho. `theme` usa as variáveis do tema do aluno (`--t-*`, claro e escuro); `paper` usa
 * cores fixas de folha branca, para a imagem baixada e a impressão (o SVG serializado não enxerga variáveis CSS).
 */
export interface RadialPaint {
  bg: string;
  dots: string;
  fg: string;
  muted: string;
  surface: string;
  shadow: string;
  centerFill: string;
  centerText: string;
  ring: string;
  eyebrow: string;
  /** cor de texto do módulo i sobre a superfície */
  ink: (i: number) => string;
  /** fundo claro das folhas do módulo i */
  tint: (i: number) => string;
  /** contorno das folhas do módulo i */
  mid: (i: number) => string;
  /** destaque de "você está aqui" */
  here: string;
}

/** Mistura simples em sRGB (para as cores fixas da folha branca). */
export function mixHex(a: string, b: string, t: number): string {
  const pa = hexRgb(a);
  const pb = hexRgb(b);
  const c = pa.map((v, i) => Math.round(v * t + pb[i]! * (1 - t)));
  return `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function hexRgb(h: string): [number, number, number] {
  const s = h.replace('#', '');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

/** Razão de contraste WCAG entre duas cores #rrggbb. */
export function contrastRatio(a: string, b: string): number {
  const lum = (h: string) => {
    const [r, g, bl] = hexRgb(h).map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const x = lum(a);
  const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export const THEME_PAINT: RadialPaint = {
  bg: 'var(--t-surface)',
  dots: 'var(--t-fg)',
  fg: 'var(--t-fg)',
  muted: 'var(--t-fg-muted)',
  surface: 'var(--t-surface)',
  shadow: 'rgb(0 0 0 / 0.16)',
  centerFill: 'var(--t-fg)',
  centerText: 'var(--t-surface)',
  ring: 'var(--t-accent-fill)',
  eyebrow: 'var(--t-fg-muted)',
  ink: (i) => `var(--mm-ink-${i % MODULE_COLORS.length})`,
  tint: (i) => `color-mix(in oklab, ${moduleColor(i).fill} 16%, var(--t-surface))`,
  mid: (i) => `color-mix(in oklab, ${moduleColor(i).fill} 55%, var(--t-surface))`,
  here: 'var(--t-accent-fill)',
};

const NAVY = '#1D1E4C';

export const PAPER_PAINT: RadialPaint = {
  bg: '#FFFFFF',
  dots: NAVY,
  fg: NAVY,
  muted: '#4A4D6E',
  surface: '#FFFFFF',
  shadow: 'rgb(29 30 76 / 0.08)',
  centerFill: NAVY,
  centerText: '#FFFFFF',
  ring: '#FF7A08',
  eyebrow: '#A84C00',
  ink: (i) => moduleColor(i).inkLight,
  tint: (i) => mixHex(moduleColor(i).fill, '#FFFFFF', 0.12),
  mid: (i) => mixHex(moduleColor(i).fill, '#FFFFFF', 0.5),
  here: '#FF7A08',
};

/**
 * Variáveis `--mm-ink-*` do tema: o escuro é o padrão da área do aluno e do estúdio; o claro vale quando
 * `<html data-theme="light">` (a mesma regra de `globals.css`). Embutido no componente, com escopo na classe `mm-theme`.
 */
export const THEME_INK_CSS = [
  `.mm-theme{${MODULE_COLORS.map((c, i) => `--mm-ink-${i}:${c.inkDark}`).join(';')}}`,
  `:root[data-theme='light'] .mm-theme{${MODULE_COLORS.map((c, i) => `--mm-ink-${i}:${c.inkLight}`).join(';')}}`,
].join('\n');
