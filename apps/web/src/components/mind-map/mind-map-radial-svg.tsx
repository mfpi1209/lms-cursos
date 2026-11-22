import type * as React from 'react';
import { RIBBON, ribbonPath, RADIAL_FONT, RADIAL_FONT_STATIC, type RadialLayout, type RadialLeaf } from './radial-geometry';
import { moduleColor, PAPER_PAINT, THEME_PAINT, type RadialPaint } from './radial-palette';

/** Situação de cada aula para o aluno (concluída, em que está, a fazer). */
export type LessonProgress = 'done' | 'current' | 'todo';

/**
 * O desenho do mapa radial em SVG, sem estado e sem efeitos: serve à tela (com as variáveis do tema), à página de
 * impressão (renderizada no servidor) e à imagem baixada (cores fixas de folha branca). A interação (zoom, arrasto,
 * botões das aulas) fica em `MindMapRadial`, por cima deste desenho.
 *
 * Partes que crescem na animação levam `data-gk` (chave da parte), para quem anima achar sem recalcular.
 */
export function MindMapRadialSvg({
  layout,
  palette = 'theme',
  idPrefix = 'mm',
  progress,
  selected = null,
  leaves,
  title,
  decorative = false,
  className,
  style,
}: {
  layout: RadialLayout;
  palette?: 'theme' | 'paper';
  idPrefix?: string;
  progress?: Readonly<Record<string, LessonProgress>>;
  /** índice da aula aberta (escurece o resto) */
  selected?: number | null;
  /** folhas da aula aberta (modo compacto) */
  leaves?: RadialLeaf[];
  /** nome acessível do desenho (quando não é decorativo) */
  title?: string;
  /** true quando outra camada (botões, lista) já dá o conteúdo ao leitor de tela */
  decorative?: boolean;
  className?: string;
  style?: React.CSSProperties;
}) {
  const paint: RadialPaint = palette === 'paper' ? PAPER_PAINT : THEME_PAINT;
  const { width: W, height: H, cx: CX, cy: CY } = layout;
  const sel = selected != null ? layout.lessons[selected] : undefined;
  const dimMod = (m: number) => (sel ? m !== sel.moduleIndex : false);
  const dimLesson = (i: number) => (sel ? i !== sel.index : false);
  const dim = (on: boolean) => `mm-dimable${on ? ' mm-dim' : ''}`;
  const statusOf = (lessonId: string | undefined): LessonProgress | undefined => (progress && lessonId ? progress[lessonId] : undefined);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      className={className}
      style={{ fontFamily: palette === 'paper' ? RADIAL_FONT_STATIC : RADIAL_FONT, display: 'block', ...style }}
      {...(decorative ? { 'aria-hidden': true, focusable: 'false' } : { role: 'img', 'aria-label': title ?? `Mapa mental do curso ${layout.header.lines.join(' ')}` })}
    >
      <defs>
        <pattern id={`${idPrefix}-dots`} width={26} height={26} patternUnits="userSpaceOnUse">
          <circle cx={2} cy={2} r={1.3} style={{ fill: paint.dots }} opacity={0.09} />
        </pattern>
        <radialGradient id={`${idPrefix}-glow`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" style={{ stopColor: paint.ring, stopOpacity: 0.16 }} />
          <stop offset="100%" style={{ stopColor: paint.ring, stopOpacity: 0 }} />
        </radialGradient>
      </defs>

      <rect width={W} height={H} style={{ fill: paint.bg }} />
      <rect width={W} height={H} fill={`url(#${idPrefix}-dots)`} />
      <circle cx={CX} cy={CY} r={300} fill={`url(#${idPrefix}-glow)`} />
      <text x={layout.header.x} y={layout.header.eyebrowY} fontSize={15} fontWeight={800} style={{ fill: paint.eyebrow, letterSpacing: 1.5 }}>
        MAPA MENTAL DO CURSO
      </text>
      <Lines lines={layout.header.lines} x={layout.header.x} y={layout.header.titleY} lh={layout.header.lineH} size={26} weight={800} fill={paint.fg} />

      {/* ramos */}
      <g>
        {layout.modules.map((m) => (
          <path key={m.id} data-gk={`m:${m.index}`} className={dim(dimMod(m.index))} d={ribbonPath(m.ribbon, RIBBON.main[0], RIBBON.main[1])} style={{ fill: moduleColor(m.index).fill }} />
        ))}
        {layout.lessons.map((l) => (
          <path key={l.id} data-gk={`l:${l.index}`} className={dim(dimLesson(l.index))} d={ribbonPath(l.ribbon, RIBBON.sub[0], RIBBON.sub[1])} style={{ fill: moduleColor(l.moduleIndex).fill }} />
        ))}
      </g>

      {/* pílulas dos módulos */}
      {layout.modules.map((m) => {
        const c = moduleColor(m.index);
        const { x, y, w, h } = m.pill;
        const px = x + w / 2;
        return (
          <g key={m.id} className={dim(dimMod(m.index))}>
            <g data-gk={`pm:${m.index}`}>
              <rect x={x} y={y + 4} width={w} height={h} rx={22} style={{ fill: paint.shadow }} />
              <rect x={x} y={y} width={w} height={h} rx={22} style={{ fill: c.fill }} />
              <text x={px} y={y + 26} fontSize={11} fontWeight={800} textAnchor="middle" style={{ fill: c.on, letterSpacing: 1.4 }}>
                {m.eyebrow}
              </text>
              <Lines lines={m.lines} x={px} y={y + 16 + 12 + 8 + 15} lh={21} size={17} weight={800} fill={c.on} anchor="middle" />
            </g>
          </g>
        );
      })}

      {/* aulas */}
      {layout.lessons.map((l) => {
        const c = moduleColor(l.moduleIndex);
        const st = statusOf(l.lessonId);
        const { x, y, w, h } = l.chip;
        const rx = Math.min(h / 2, 19);
        const isSel = sel?.index === l.index;
        const { x: nx, y: ny } = l.node;
        return (
          <g key={l.id} className={dim(dimLesson(l.index))}>
            <g data-gk={`cl:${l.index}`} className={`mm-chip${isSel ? ' mm-sel' : ''}`} data-lesson={l.index}>
              <rect x={x} y={y + 3} width={w} height={h} rx={rx} style={{ fill: paint.shadow }} />
              <rect className="mm-chip-bg" x={x} y={y} width={w} height={h} rx={rx} strokeWidth={isSel ? 3.5 : 1.6} style={{ fill: paint.surface, stroke: c.fill }} />
              {st === 'current' && <circle className="mm-halo" data-noexport="" cx={nx} cy={ny} r={18} style={{ fill: paint.here }} />}
              {st === 'done' ? (
                <>
                  <circle cx={nx} cy={ny} r={15} style={{ fill: c.fill }} />
                  <path d={`M${nx - 6.5} ${ny + 0.5}l4.2 4.2 8.6-9`} fill="none" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" style={{ stroke: c.on }} />
                </>
              ) : st === 'current' ? (
                <>
                  <circle cx={nx} cy={ny} r={15} strokeWidth={5} style={{ fill: paint.surface, stroke: paint.here }} />
                  <circle cx={nx} cy={ny} r={5.5} style={{ fill: c.fill }} />
                </>
              ) : st === 'todo' ? (
                <>
                  <circle cx={nx} cy={ny} r={14} strokeWidth={3} style={{ fill: paint.surface, stroke: c.fill }} />
                  <text x={nx} y={ny + 4.6} fontSize={13} fontWeight={800} textAnchor="middle" style={{ fill: paint.ink(l.moduleIndex) }}>
                    {l.num}
                  </text>
                </>
              ) : (
                <>
                  <circle cx={nx} cy={ny} r={15} style={{ fill: c.fill }} />
                  <text x={nx} y={ny + 4.6} fontSize={13} fontWeight={800} textAnchor="middle" style={{ fill: c.on }}>
                    {l.num}
                  </text>
                </>
              )}
              <Lines lines={l.lines} x={l.textX} y={l.textY} lh={19} size={15} weight={600} fill={paint.fg} anchor={l.dir > 0 ? 'start' : 'end'} />
            </g>
          </g>
        );
      })}

      {/* folhas: todas no modo aberto; só as da aula aberta no compacto */}
      {layout.mode === 'open' && layout.lessons.map((l) => <Leaves key={l.id} leaves={l.leaves} moduleIndex={l.moduleIndex} dir={l.dir} paint={paint} animate={false} />)}
      {layout.mode === 'compact' && sel && leaves && leaves.length > 0 && <Leaves key={`f-${sel.id}`} leaves={leaves} moduleIndex={sel.moduleIndex} dir={sel.dir} paint={paint} animate />}

      {/* centro */}
      <g data-gk="c">
        <circle cx={CX} cy={CY} r={layout.center.ringR} fill="none" strokeWidth={3} strokeDasharray="2 9" strokeLinecap="round" style={{ stroke: paint.ring }} />
        <circle cx={CX} cy={CY + 5} r={layout.center.r} style={{ fill: paint.shadow }} />
        <circle cx={CX} cy={CY} r={layout.center.r} style={{ fill: paint.centerFill }} />
        <Lines lines={layout.center.lines} x={CX} y={layout.center.firstBaseline} lh={layout.center.lineH} size={24} weight={800} fill={paint.centerText} anchor="middle" />
        <text x={CX} y={layout.center.countY} fontSize={13} fontWeight={700} textAnchor="middle" opacity={0.8} style={{ fill: paint.centerText, letterSpacing: 0.5 }}>
          {layout.center.countLabel}
        </text>
      </g>
    </svg>
  );
}

function Leaves({ leaves, moduleIndex, dir, paint, animate }: { leaves: RadialLeaf[]; moduleIndex: number; dir: 1 | -1; paint: RadialPaint; animate: boolean }) {
  const c = moduleColor(moduleIndex);
  return (
    <g>
      {leaves.map((f, k) => (
        <path key={`t${k}`} className={animate ? 'mm-twig' : undefined} d={ribbonPath(f.twig, RIBBON.twig[0], RIBBON.twig[1])} opacity={0.85} style={{ fill: c.fill, ...(animate ? { animationDelay: `${k * 50}ms` } : {}) }} />
      ))}
      {leaves.map((f, k) => {
        const ix = f.iconX;
        const cy = f.cy;
        return (
          <g key={`f${k}`} className={animate ? 'mm-leaf' : undefined} style={animate ? { animationDelay: `${160 + k * 70}ms` } : undefined}>
            <rect x={f.box.x} y={f.box.y} width={f.box.w} height={f.box.h} rx={12} strokeWidth={1.4} style={{ fill: paint.tint(moduleIndex), stroke: paint.mid(moduleIndex) }} />
            <path d={`M${ix} ${cy + 8}C${ix} ${cy - 2} ${ix + 7} ${cy - 9} ${ix + 18} ${cy - 9}C${ix + 18} ${cy + 1} ${ix + 11} ${cy + 8} ${ix} ${cy + 8}Z`} style={{ fill: c.fill }} />
            <path d={`M${ix + 1.5} ${cy + 6.5}L${ix + 12} ${cy - 4}`} strokeWidth={1.5} strokeLinecap="round" style={{ stroke: paint.surface }} />
            <Lines lines={f.lines} x={f.textX} y={f.textY} lh={17} size={13.5} weight={600} fill={paint.fg} anchor={dir > 0 ? 'start' : 'end'} />
          </g>
        );
      })}
    </g>
  );
}

function Lines({ lines, x, y, lh, size, weight, fill, anchor = 'start' }: { lines: string[]; x: number; y: number; lh: number; size: number; weight: number; fill: string; anchor?: 'start' | 'middle' | 'end' }) {
  return (
    <text x={x} y={y} fontSize={size} fontWeight={weight} textAnchor={anchor} style={{ fill }}>
      {lines.map((s, i) => (
        <tspan key={i} x={x} dy={i ? lh : 0}>
          {s}
        </tspan>
      ))}
    </text>
  );
}

/**
 * Estilos embutidos do desenho (escurecer, folhas brotando, halo de "você está aqui"), com a animação desligada em
 * `prefers-reduced-motion`. Escopo na classe `mm-svg`.
 */
export const RADIAL_SVG_CSS = `
.mm-svg .mm-dimable{transition:opacity .35s ease}
.mm-svg .mm-dim{opacity:.14}
.mm-svg .mm-chip-bg{transition:stroke-width .2s}
.mm-svg .mm-chip.mm-hot .mm-chip-bg{stroke-width:3.5px}
.mm-svg .mm-leaf{opacity:0;transform-box:fill-box;transform-origin:center;animation:mm-leaf-in .45s cubic-bezier(.2,.9,.3,1.2) forwards}
.mm-svg .mm-twig{opacity:0;animation:mm-fade .35s ease-out forwards}
.mm-svg .mm-halo{transform-box:fill-box;transform-origin:center;animation:mm-halo 2.2s ease-out infinite}
@keyframes mm-leaf-in{from{opacity:0;transform:scale(.6)}to{opacity:1;transform:scale(1)}}
@keyframes mm-fade{from{opacity:0}to{opacity:.85}}
@keyframes mm-halo{0%{transform:scale(.8);opacity:.5}80%,100%{transform:scale(1.9);opacity:0}}
@media (prefers-reduced-motion: reduce){
  .mm-svg .mm-dimable,.mm-svg .mm-chip-bg{transition:none}
  .mm-svg .mm-leaf{animation:none;opacity:1}
  .mm-svg .mm-twig{animation:none;opacity:.85}
  .mm-svg .mm-halo{animation:none;opacity:0}
}
`;
