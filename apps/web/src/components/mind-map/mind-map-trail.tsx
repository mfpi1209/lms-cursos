'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowRight, Check, ChevronDown } from 'lucide-react';
import type { MindMapNode } from '@lms/course-schema';
import { cn } from '@/lib/utils';
import { moduleColor, THEME_INK_CSS } from './radial-palette';
import { PROGRESS_TEXT, ProgressLegend } from './mind-map-radial';
import type { LessonProgress } from './mind-map-radial-svg';

/**
 * Trilha do curso (o estilo 2 do protótipo), padrão no celular: de cima para baixo, uma estação por aula, agrupada
 * por módulo, com a cor de cada módulo. Mostra o que já foi feito, onde o aluno está e o que falta (ícone e texto,
 * não só cor). Tocar numa estação abre as ideias-chave e o link da aula logo abaixo dela; Esc fecha.
 */
export function MindMapTrail({ map, lessonHrefs, progress, idPrefix = 'mapa' }: { map: MindMapNode; lessonHrefs?: Readonly<Record<string, string>>; progress?: Readonly<Record<string, LessonProgress>>; idPrefix?: string }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const btnRefs = React.useRef(new Map<string, HTMLButtonElement | null>());
  const mods = map.children.filter((m) => m.children.length > 0);
  const lessons = mods.flatMap((m) => m.children);
  const statusOf = (l: MindMapNode): LessonProgress | undefined => (progress && l.lessonId ? progress[l.lessonId] : undefined);
  const done = lessons.filter((l) => statusOf(l) === 'done').length;
  const total = lessons.length;
  let num = 0;

  const close = (id: string) => {
    setOpen(null);
    btnRefs.current.get(id)?.focus();
  };

  return (
    <div className="mm-theme overflow-hidden rounded-[18px] border border-line bg-surface" data-testid="mind-map-trail">
      <style>{THEME_INK_CSS + TRAIL_CSS}</style>
      {progress && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-line px-4 py-4 sm:px-5">
          <div className="min-w-[220px] flex-1">
            <p className="mb-1.5 text-[15px] font-bold text-fg">
              {done} de {total} {total === 1 ? 'aula feita' : 'aulas feitas'}
              {total - done > 0 && <span className="font-medium text-fg-muted"> · {total - done === 1 ? 'falta 1' : `faltam ${total - done}`}</span>}
            </p>
            <div role="progressbar" aria-label="Progresso no curso" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-valuetext={`${done} de ${total} aulas feitas`} className="h-2.5 overflow-hidden rounded-full bg-surface-2">
              <span className="block h-full rounded-full bg-accent-fill" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
            </div>
          </div>
          <ProgressLegend />
        </div>
      )}

      <ol className="m-0 list-none space-y-2 px-3 py-4 sm:px-5" aria-label={`Trilha do curso ${map.label}`}>
        {mods.map((m, mi) => {
          const c = moduleColor(mi);
          return (
            <li key={m.id}>
              <div className="flex items-start gap-3 py-2">
                <span aria-hidden="true" className="mt-1 ml-[13px] size-[18px] shrink-0 rotate-45 rounded-[4px] border-[3px] border-surface" style={{ background: c.fill }} />
                <div className="min-w-0 pl-2">
                  <p className="text-[11.5px] font-extrabold tracking-[0.1em] uppercase" style={{ color: `var(--mm-ink-${mi % 8})` }}>
                    Módulo {mi + 1}
                  </p>
                  <h3 className="text-lg leading-snug font-extrabold text-fg [overflow-wrap:anywhere]">{m.label}</h3>
                </div>
              </div>
              <ol className="m-0 list-none p-0">
                {m.children.map((l, li) => {
                  num++;
                  const n = num;
                  const st = statusOf(l);
                  const isOpen = open === l.id;
                  const cardId = `${idPrefix}-trilha-${l.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
                  const href = l.lessonId ? lessonHrefs?.[l.lessonId] : undefined;
                  const last = li === m.children.length - 1;
                  return (
                    <li key={l.id} className="relative pl-[56px]">
                      {/* trecho da trilha: cheio no que já foi feito, tracejado no que falta */}
                      <span
                        aria-hidden="true"
                        className="absolute top-0 left-[19px] w-1.5 rounded-full"
                        style={{
                          bottom: last ? 'auto' : 0,
                          height: last ? 30 : undefined,
                          background: st === 'done' ? c.fill : st === 'current' ? `linear-gradient(${c.fill} 0 50%, transparent 50%)` : `repeating-linear-gradient(${c.fill} 0 4px, transparent 4px 12px)`,
                          opacity: st === 'done' || st === 'current' ? 1 : 0.7,
                        }}
                      />
                      <Station status={st} num={n} moduleIndex={mi} />
                      <button
                        ref={(el) => {
                          btnRefs.current.set(l.id, el);
                        }}
                        type="button"
                        className={cn(
                          'flex min-h-[64px] w-full items-start gap-2 rounded-[14px] px-3 py-2.5 text-left',
                          'hover:bg-fg/5 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent',
                          isOpen && 'bg-fg/5',
                        )}
                        aria-expanded={isOpen}
                        aria-controls={cardId}
                        onClick={() => setOpen(isOpen ? null : l.id)}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-[11.5px] font-extrabold tracking-[0.08em] uppercase" style={{ color: `var(--mm-ink-${mi % 8})` }}>
                              Aula {n}
                            </span>
                            {st === 'done' && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-fg px-2 py-0.5 text-xs font-extrabold text-surface">
                                <Check className="size-3" strokeWidth={3} aria-hidden="true" />
                                {PROGRESS_TEXT.done}
                              </span>
                            )}
                            {st === 'current' && <span className="rounded-full bg-accent-fill px-2 py-0.5 text-xs font-extrabold text-accent-fill-fg">{PROGRESS_TEXT.current}</span>}
                            {st === 'todo' && <span className="sr-only">{PROGRESS_TEXT.todo}</span>}
                          </span>
                          <span className="mt-0.5 block text-[15px] leading-snug font-semibold text-fg [overflow-wrap:anywhere]">{l.label}</span>
                        </span>
                        <ChevronDown className={cn('mt-1 size-5 shrink-0 text-fg-faint transition-transform motion-reduce:transition-none', isOpen && 'rotate-180')} aria-hidden="true" />
                        <span className="sr-only">{l.children.length ? 'Ver ideias-chave' : 'Ver a aula'}</span>
                      </button>
                      <div
                        id={cardId}
                        hidden={!isOpen}
                        className="mm-pop relative mx-1 mt-1 mb-3 rounded-[16px] border border-line bg-surface p-4 shadow-[0_18px_40px_-28px_rgb(0_0_0/0.6)]"
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            close(l.id);
                          }
                        }}
                      >
                        <span aria-hidden="true" className="absolute top-0 right-4 left-4 h-1 rounded-b-md" style={{ background: c.fill }} />
                        {l.children.length > 0 && (
                          <ul className="m-0 mb-3 grid list-none gap-2 p-0" aria-label="Ideias-chave">
                            {l.children.map((idea) => (
                              <li key={idea.id} className="grid grid-cols-[20px_1fr] items-start gap-2 text-[15px] leading-snug text-fg">
                                <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" className="mt-0.5">
                                  <path d="M4 20C4 10 10 4 20 4c0 10-6 16-16 16z" style={{ fill: c.fill }} />
                                  <path d="M5 19L15 9" strokeWidth={1.6} strokeLinecap="round" style={{ stroke: 'var(--t-surface)' }} />
                                </svg>
                                <span className="min-w-0 [overflow-wrap:anywhere]">{idea.label}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {href ? (
                          <Link
                            href={href}
                            className="inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-bold hover:brightness-105 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent"
                            style={{ background: c.fill, color: c.on }}
                            aria-label={`Abrir a aula ${n}: ${l.label}`}
                          >
                            Abrir a aula
                            <ArrowRight className="size-4" aria-hidden="true" />
                          </Link>
                        ) : (
                          !l.children.length && <p className="text-sm text-fg-muted">Esta aula ainda não tem ideias-chave.</p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Station({ status, num, moduleIndex }: { status: LessonProgress | undefined; num: number; moduleIndex: number }) {
  const c = moduleColor(moduleIndex);
  return (
    <span aria-hidden="true" className="absolute top-3 left-[4px] grid size-9 place-items-center">
      {status === 'current' && <span className="mm-ping absolute inset-0 rounded-full bg-accent-fill" />}
      {status === 'done' ? (
        <span className="relative grid size-9 place-items-center rounded-full border-[3px] border-surface" style={{ background: c.fill, color: c.on }}>
          <Check className="size-4" strokeWidth={3.2} />
        </span>
      ) : status === 'current' ? (
        <span className="relative grid size-9 place-items-center rounded-full border-[5px] border-accent-fill bg-surface">
          <span className="size-3 rounded-full" style={{ background: c.fill }} />
        </span>
      ) : status === 'todo' ? (
        <span className="relative grid size-8 place-items-center rounded-full border-[3px] bg-surface text-[13px] font-extrabold" style={{ borderColor: c.fill, color: `var(--mm-ink-${moduleIndex % 8})` }}>
          {num}
        </span>
      ) : (
        <span className="relative grid size-8 place-items-center rounded-full text-[13px] font-extrabold" style={{ background: c.fill, color: c.on }}>
          {num}
        </span>
      )}
    </span>
  );
}

const TRAIL_CSS = `
.mm-ping{animation:mm-ping 2.2s ease-out infinite}
@keyframes mm-ping{0%{transform:scale(.7);opacity:.55}80%,100%{transform:scale(1.8);opacity:0}}
.mm-pop:not([hidden]){animation:mm-pop .22s ease-out}
@keyframes mm-pop{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion: reduce){.mm-ping,.mm-pop:not([hidden]){animation:none}.mm-ping{opacity:0}}
`;
