'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowRight, Maximize2, Minus, Plus, X } from 'lucide-react';
import type { MindMapNode } from '@lms/course-schema';
import { cn } from '@/lib/utils';
import { easeOut, growTiming, leavesFor, radialInputOf, radialLayout, ribbonPath, RIBBON, type Bezier } from './radial-geometry';
import { moduleColor, THEME_INK_CSS } from './radial-palette';
import { MindMapRadialSvg, RADIAL_SVG_CSS, type LessonProgress } from './mind-map-radial-svg';

export const PROGRESS_TEXT: Record<LessonProgress, string> = { done: 'Feita', current: 'Você está aqui', todo: 'A fazer' };

type View = { s: number; x: number; y: number };

/**
 * Mapa mental radial interativo (o estilo aprovado no protótipo): curso no centro, um ramo por módulo, aulas nas
 * pontas. Tocar numa aula (ou Enter/Espaço no botão dela) aproxima até ela, faz brotar as ideias-chave como folhas
 * e mostra a barra com "Abrir a aula"; Esc fecha. Arrasto, pinça, Ctrl + roda e os botões aproximam e afastam.
 *
 * O desenho é o `MindMapRadialSvg`; aqui ficam só a câmera (transformação do quadro, sem renderizar de novo), a
 * animação de crescer (desligada com `prefers-reduced-motion`) e os botões das aulas, por cima do desenho.
 */
export function MindMapRadial({
  map,
  lessonHrefs,
  progress,
  size = 'full',
  idPrefix = 'mapa',
}: {
  map: MindMapNode;
  lessonHrefs?: Readonly<Record<string, string>>;
  progress?: Readonly<Record<string, LessonProgress>>;
  /** `compact`: palco mais baixo (prévia do estúdio) */
  size?: 'full' | 'compact';
  idPrefix?: string;
}) {
  const layout = React.useMemo(() => radialLayout(radialInputOf(map), 'compact'), [map]);
  const [sel, setSel] = React.useState<number | null>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const infoRef = React.useRef<HTMLDivElement>(null);
  const btnRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const view = React.useRef<View>({ s: 0.4, x: 0, y: 0 });
  const grow = React.useRef<{ raf: number; done: boolean }>({ raf: 0, done: false });
  const reduced = React.useRef(false);
  const selRef = React.useRef<number | null>(null);
  selRef.current = sel;
  const leaves = React.useMemo(() => (sel != null ? leavesFor(layout, sel) : []), [layout, sel]);
  const infoId = `${idPrefix}-radial-info`;
  const selLesson = sel != null ? layout.lessons[sel] : undefined;

  /* ---------- câmera ---------- */
  const apply = React.useCallback((anim: boolean) => {
    const c = canvasRef.current;
    if (!c) return;
    const v = view.current;
    c.style.transition = anim && !reduced.current ? 'transform .6s cubic-bezier(.2,.8,.2,1)' : 'none';
    c.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.s})`;
  }, []);
  const fitScale = React.useCallback(() => {
    const st = stageRef.current;
    if (!st || !st.clientWidth) return 0.4;
    return Math.min(st.clientWidth / layout.width, st.clientHeight / layout.height) * 0.98;
  }, [layout]);
  const fit = React.useCallback(
    (anim: boolean) => {
      const st = stageRef.current;
      if (!st || !st.clientWidth) return;
      const s = fitScale();
      view.current = { s, x: (st.clientWidth - layout.width * s) / 2, y: (st.clientHeight - layout.height * s) / 2 };
      apply(anim);
    },
    [apply, fitScale, layout],
  );
  const zoomAt = React.useCallback(
    (factor: number, px?: number, py?: number, anim = false) => {
      const st = stageRef.current;
      if (!st) return;
      const v = view.current;
      const cx = px ?? st.clientWidth / 2;
      const cy = py ?? st.clientHeight / 2;
      const ns = clamp(v.s * factor, fitScale() * 0.8, 2.6);
      view.current = { s: ns, x: cx - (cx - v.x) * (ns / v.s), y: cy - (cy - v.y) * (ns / v.s) };
      apply(anim);
    },
    [apply, fitScale],
  );

  /* ---------- animação de crescer ---------- */
  const setProg = React.useCallback(
    (p: number) => {
      const svg = canvasRef.current?.querySelector('svg');
      if (!svg) return;
      const tm = growTiming(layout);
      const local = (t: { t0: number; t1: number }) => easeOut(clamp((p - t.t0) / (t.t1 - t.t0), 0, 1));
      const path = (key: string, P: Bezier, w: readonly [number, number], t: { t0: number; t1: number }) => {
        const el = svg.querySelector(`[data-gk="${key}"]`);
        if (el) el.setAttribute('d', ribbonPath(P, w[0], w[1], local(t)));
      };
      const fade = (key: string, t: { t0: number; t1: number }) => {
        const el = svg.querySelector<SVGGElement>(`[data-gk="${key}"]`);
        if (el) el.style.opacity = p >= 1 ? '' : local(t).toFixed(3);
      };
      for (const m of layout.modules) {
        const t = tm.mod(m.index);
        path(`m:${m.index}`, m.ribbon, RIBBON.main, t.branch);
        fade(`pm:${m.index}`, t.pill);
      }
      for (const l of layout.lessons) {
        const t = tm.lesson(l);
        path(`l:${l.index}`, l.ribbon, RIBBON.sub, t.branch);
        fade(`cl:${l.index}`, t.chip);
      }
      fade('c', tm.center);
    },
    [layout],
  );
  const finishGrow = React.useCallback(() => {
    cancelAnimationFrame(grow.current.raf);
    if (!grow.current.done) setProg(1);
    grow.current.done = true;
  }, [setProg]);

  React.useLayoutEffect(() => {
    reduced.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    grow.current.done = false;
    if (reduced.current) {
      grow.current.done = true;
      return;
    }
    setProg(0);
    const st = stageRef.current;
    if (!st) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting) || grow.current.done) return;
        io.disconnect();
        const t0 = performance.now();
        const dur = 2100;
        const tick = (now: number) => {
          const p = clamp((now - t0) / dur, 0, 1);
          setProg(p * 1.02);
          if (p < 1) grow.current.raf = requestAnimationFrame(tick);
          else finishGrow();
        };
        grow.current.raf = requestAnimationFrame(tick);
      },
      { threshold: 0.3 },
    );
    io.observe(st);
    return () => {
      io.disconnect();
      cancelAnimationFrame(grow.current.raf);
      setProg(1);
      grow.current.done = true;
    };
  }, [setProg, finishGrow]);

  /* ---------- tamanho do palco ---------- */
  React.useEffect(() => {
    const st = stageRef.current;
    if (!st) return;
    let last = '';
    const ro = new ResizeObserver(() => {
      const key = `${st.clientWidth}x${st.clientHeight}`;
      if (key === last || !st.clientWidth) return;
      last = key;
      if (selRef.current == null) fit(false);
    });
    ro.observe(st);
    return () => ro.disconnect();
  }, [fit]);

  /* ---------- aproximar até a aula aberta ---------- */
  React.useEffect(() => {
    if (sel == null) return;
    const st = stageRef.current;
    const l = layout.lessons[sel];
    if (!st || !l) return;
    const W = st.clientWidth;
    const H = st.clientHeight - ((infoRef.current?.offsetHeight ?? 0) + 20);
    const lx = leaves.length ? Math.min(...leaves.map((f) => f.box.x)) : l.chip.x;
    const lx2 = leaves.length ? Math.max(...leaves.map((f) => f.box.x + f.box.w)) : l.chip.x + l.chip.w;
    const ly = leaves.length ? Math.min(...leaves.map((f) => f.box.y)) : l.chip.y;
    const ly2 = leaves.length ? Math.max(...leaves.map((f) => f.box.y + f.box.h)) : l.chip.y + l.chip.h;
    const bb = { x: Math.min(lx, l.chip.x), y: Math.min(ly, l.chip.y), x2: Math.max(lx2, l.chip.x + l.chip.w), y2: Math.max(ly2, l.chip.y + l.chip.h) };
    let bx = bb.x;
    let bw = bb.x2 - bb.x;
    const bh = bb.y2 - bb.y;
    let s = Math.min(W / (bw + 80), H / (bh + 60), 1.25);
    if (s < 0.78 && leaves.length) {
      s = Math.min(0.95, W / (lx2 - lx + 40), H / (bh + 70));
      bx = lx;
      bw = lx2 - lx;
    }
    s = Math.max(s, fitScale());
    view.current = { s, x: W / 2 - (bx + bw / 2) * s, y: H / 2 - (bb.y + bh / 2) * s };
    apply(true);
  }, [sel, leaves, layout, apply, fitScale]);

  const select = (i: number | null) => {
    finishGrow();
    setSel(i);
    if (i == null) fit(true);
  };
  const close = () => {
    const i = selRef.current;
    select(null);
    if (i != null) btnRefs.current[i]?.focus({ preventScroll: true });
  };

  const ensureVisible = (i: number) => {
    const st = stageRef.current;
    const l = layout.lessons[i];
    if (!st || !l) return;
    const v = view.current;
    const x1 = l.chip.x * v.s + v.x;
    const x2 = (l.chip.x + l.chip.w) * v.s + v.x;
    const y1 = l.chip.y * v.s + v.y;
    const y2 = (l.chip.y + l.chip.h) * v.s + v.y;
    if (x1 >= 8 && y1 >= 8 && x2 <= st.clientWidth - 8 && y2 <= st.clientHeight - 8) return;
    view.current = { ...v, x: st.clientWidth / 2 - (l.chip.x + l.chip.w / 2) * v.s, y: st.clientHeight / 2 - (l.chip.y + l.chip.h / 2) * v.s };
    apply(true);
  };
  const hot = (i: number, on: boolean) => canvasRef.current?.querySelector(`[data-lesson="${i}"]`)?.classList.toggle('mm-hot', on);

  /* ---------- arrasto, pinça e roda ---------- */
  const ptrs = React.useRef(new Map<number, { x: number; y: number }>());
  const drag = React.useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const pinch = React.useRef<{ d: number; s: number; mx: number; my: number; vx: number; vy: number } | null>(null);
  const moved = React.useRef(false);
  const rel = (e: { clientX: number; clientY: number }) => {
    const r = stageRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as HTMLElement).closest('[data-mm-ui]')) return;
    const p = rel(e);
    ptrs.current.set(e.pointerId, p);
    if (ptrs.current.size === 1) {
      drag.current = { x: p.x, y: p.y, vx: view.current.x, vy: view.current.y };
      moved.current = false;
    } else if (ptrs.current.size === 2) {
      const [a, b] = [...ptrs.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      pinch.current = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: view.current.s, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, vx: view.current.x, vy: view.current.y };
      moved.current = true;
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!ptrs.current.has(e.pointerId)) return;
    const p = rel(e);
    ptrs.current.set(e.pointerId, p);
    const pc = pinch.current;
    if (pc && ptrs.current.size >= 2) {
      const [a, b] = [...ptrs.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const ns = clamp((pc.s * Math.hypot(a.x - b.x, a.y - b.y)) / pc.d, fitScale() * 0.8, 2.6);
      const wx = (pc.mx - pc.vx) / pc.s;
      const wy = (pc.my - pc.vy) / pc.s;
      view.current = { s: ns, x: (a.x + b.x) / 2 - wx * ns, y: (a.y + b.y) / 2 - wy * ns };
      apply(false);
      return;
    }
    const d = drag.current;
    if (d) {
      const dx = p.x - d.x;
      const dy = p.y - d.y;
      if (!moved.current && Math.hypot(dx, dy) > 6) {
        moved.current = true;
        stageRef.current?.classList.add('cursor-grabbing');
        try {
          stageRef.current?.setPointerCapture(e.pointerId);
        } catch {
          /* sem captura */
        }
      }
      if (moved.current) {
        view.current = { ...view.current, x: d.vx + dx, y: d.vy + dy };
        apply(false);
      }
    }
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    ptrs.current.delete(e.pointerId);
    if (ptrs.current.size < 2) pinch.current = null;
    if (ptrs.current.size === 1) {
      const p = [...ptrs.current.values()][0]!;
      drag.current = { x: p.x, y: p.y, vx: view.current.x, vy: view.current.y };
    }
    if (ptrs.current.size === 0) {
      drag.current = null;
      stageRef.current?.classList.remove('cursor-grabbing');
      setTimeout(() => (moved.current = false), 0);
    }
  };
  React.useEffect(() => {
    const st = stageRef.current;
    if (!st) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const p = rel(e);
      zoomAt(Math.exp(-e.deltaY * 0.01), p.x, p.y);
    };
    st.addEventListener('wheel', onWheel, { passive: false });
    return () => st.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const href = selLesson?.lessonId ? lessonHrefs?.[selLesson.lessonId] : undefined;
  const selStatus = selLesson?.lessonId ? progress?.[selLesson.lessonId] : undefined;

  return (
    <div
      className="mm-theme space-y-2"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && selRef.current != null) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <style>{THEME_INK_CSS + RADIAL_SVG_CSS + RADIAL_UI_CSS}</style>
      <div
        ref={stageRef}
        className={cn('relative cursor-grab touch-none overflow-hidden rounded-[18px] border border-line bg-surface select-none', size === 'compact' ? 'h-[420px]' : 'h-[500px] md:h-[clamp(520px,74vh,800px)]')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClickCapture={(e) => {
          if (moved.current) {
            e.stopPropagation();
            e.preventDefault();
          }
        }}
        data-testid="mind-map-radial"
      >
        <div ref={canvasRef} className="absolute top-0 left-0 origin-top-left will-change-transform" style={{ width: layout.width, height: layout.height, transform: 'scale(0.4)' }}>
          <MindMapRadialSvg layout={layout} idPrefix={`${idPrefix}-r`} progress={progress} selected={sel} leaves={leaves} decorative className="mm-svg" />
          {layout.lessons.map((l) => {
            const st = l.lessonId ? progress?.[l.lessonId] : undefined;
            return (
              <button
                key={l.id}
                ref={(el) => {
                  btnRefs.current[l.index] = el;
                }}
                type="button"
                className="mm-hit"
                style={{ left: l.chip.x - 4, top: l.chip.y - 4, width: l.chip.w + 8, height: l.chip.h + 8 }}
                aria-expanded={sel === l.index}
                aria-controls={infoId}
                onClick={() => select(sel === l.index ? null : l.index)}
                onPointerEnter={() => hot(l.index, true)}
                onPointerLeave={() => hot(l.index, false)}
                onFocus={() => {
                  hot(l.index, true);
                  ensureVisible(l.index);
                }}
                onBlur={() => hot(l.index, false)}
              >
                <span className="sr-only">
                  Aula {l.num}: {l.label}. Módulo {l.moduleIndex + 1}.{st ? ` ${PROGRESS_TEXT[st]}.` : ''} {l.ideas.length ? 'Mostrar ideias-chave' : 'Mostrar a aula'}
                </span>
              </button>
            );
          })}
        </div>

        <div data-mm-ui className="absolute top-3 right-3 z-[3] flex flex-col gap-1.5">
          <button type="button" className={iconBtn} onClick={() => zoomAt(1.35, undefined, undefined, true)} aria-label="Aproximar">
            <Plus className="size-[18px]" aria-hidden="true" />
          </button>
          <button type="button" className={iconBtn} onClick={() => zoomAt(1 / 1.35, undefined, undefined, true)} aria-label="Afastar">
            <Minus className="size-[18px]" aria-hidden="true" />
          </button>
          <button type="button" className={iconBtn} onClick={() => (sel != null ? select(null) : fit(true))} aria-label="Ver o mapa inteiro">
            <Maximize2 className="size-[18px]" aria-hidden="true" />
          </button>
        </div>

        <div
          ref={infoRef}
          id={infoId}
          data-mm-ui
          hidden={!selLesson}
          className="absolute right-3 bottom-3 left-3 z-[4] flex flex-wrap items-center gap-3 rounded-[18px] border border-line bg-surface py-2.5 pr-2.5 pl-4 shadow-[0_18px_40px_-24px_rgb(0_0_0/0.55)]"
        >
          <div className="min-w-0 flex-[1_1_200px]" aria-live="polite">
            {selLesson && (
              <>
                <p className="m-0 text-xs font-extrabold tracking-[0.06em] uppercase" style={{ color: `var(--mm-ink-${selLesson.moduleIndex % 8})` }}>
                  Módulo {selLesson.moduleIndex + 1} · Aula {selLesson.num}
                  {selLesson.ideas.length ? ` · ${selLesson.ideas.length} ${selLesson.ideas.length === 1 ? 'ideia-chave' : 'ideias-chave'}` : ''}
                  {selStatus ? ` · ${PROGRESS_TEXT[selStatus]}` : ''}
                </p>
                <p className="m-0 leading-snug font-bold text-fg [overflow-wrap:anywhere]">{selLesson.label}</p>
                {selLesson.ideas.length > 0 && (
                  <ul className="sr-only">
                    {selLesson.ideas.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
          <div className="flex w-full gap-1.5 sm:w-auto">
            {href && selLesson && (
              <Link href={href} className={openBtn} aria-label={`Abrir a aula ${selLesson.num}: ${selLesson.label}`} style={{ background: moduleColor(selLesson.moduleIndex).fill, color: moduleColor(selLesson.moduleIndex).on }}>
                Abrir a aula
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            )}
            <button type="button" className={iconBtn} onClick={close} aria-label="Fechar a aula e ver o mapa inteiro">
              <X className="size-[18px]" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
      <p className="text-[13px] text-fg-faint">Arraste para mover. Use os botões, a pinça ou Ctrl com a roda do mouse para aproximar. Tab passa pelas aulas; Esc fecha a aula aberta.</p>
    </div>
  );
}

/** Legenda do progresso (feita, você está aqui, a fazer), com ícone além da cor. */
export function ProgressLegend({ className }: { className?: string }) {
  return (
    <ul className={cn('m-0 flex list-none flex-wrap gap-x-4 gap-y-2 p-0 text-[13px] font-semibold text-fg-muted', className)} aria-label="Legenda">
      <li className="inline-flex items-center gap-1.5">
        <ProgressIcon status="done" color="var(--t-fg)" on="var(--t-surface)" />
        Feita
      </li>
      <li className="inline-flex items-center gap-1.5">
        <ProgressIcon status="current" color="var(--t-fg)" on="var(--t-surface)" />
        Você está aqui
      </li>
      <li className="inline-flex items-center gap-1.5">
        <ProgressIcon status="todo" color="var(--t-fg-muted)" on="var(--t-surface)" />
        A fazer
      </li>
    </ul>
  );
}

/** Ícone do estado da aula (o mesmo desenho do nó no mapa e da estação na trilha). */
export function ProgressIcon({ status, color, on, size = 18, label }: { status: LessonProgress; color: string; on: string; size?: number; label?: string | number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className="shrink-0">
      {status === 'done' ? (
        <>
          <circle cx={12} cy={12} r={10.5} style={{ fill: color }} />
          <path d="M7.5 12.5l3 3 6-6.5" fill="none" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round" style={{ stroke: on }} />
        </>
      ) : status === 'current' ? (
        <>
          <circle cx={12} cy={12} r={9.5} strokeWidth={3.5} style={{ fill: on, stroke: 'var(--t-accent-fill)' }} />
          <circle cx={12} cy={12} r={4} style={{ fill: color }} />
        </>
      ) : (
        <>
          <circle cx={12} cy={12} r={9.5} strokeWidth={2.5} style={{ fill: on, stroke: color }} />
          {label != null && (
            <text x={12} y={16} fontSize={11} fontWeight={800} textAnchor="middle" style={{ fill: color }}>
              {label}
            </text>
          )}
        </>
      )}
    </svg>
  );
}

function clamp(v: number, a: number, b: number) {
  return Math.max(a, Math.min(b, v));
}

const RADIAL_UI_CSS = `
.mm-hit{position:absolute;appearance:none;background:transparent;border:0;padding:0;margin:0;border-radius:22px;cursor:pointer}
.mm-hit:focus-visible{outline:6px solid var(--t-fg);outline-offset:5px;box-shadow:0 0 0 16px color-mix(in oklab,var(--t-accent-fill) 55%,transparent)}
`;

const iconBtn = cn(
  'grid size-11 shrink-0 place-items-center rounded-full border border-line-strong bg-surface text-fg shadow-[0_6px_16px_-10px_rgb(0_0_0/0.5)]',
  'hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent',
);

const openBtn = cn(
  'inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full px-4 text-sm font-bold sm:flex-none',
  'hover:brightness-105 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent',
);
