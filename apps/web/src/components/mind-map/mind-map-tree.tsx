'use client';

import * as React from 'react';
import Link from 'next/link';
import { ChevronRight, ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import type { MindMapNode } from '@lms/course-schema';
import { cn } from '@/lib/utils';

/**
 * Mapa mental em árvore que abre e fecha, em HTML puro (sem biblioteca de diagramas): curso na raiz, módulos,
 * aulas e ideias-chave. Cada ramo tem um botão de abrir e fechar (Enter ou Espaço); cada aula vira link quando há
 * endereço em `lessonHrefs`. Logo abaixo, a mesma informação como lista de tópicos, para leitor de tela e para
 * quem prefere ler em lista.
 */
export function MindMapTree({ map, lessonHrefs, idPrefix = 'mapa', showOutline = true }: { map: MindMapNode; lessonHrefs?: Readonly<Record<string, string>>; idPrefix?: string; showOutline?: boolean }) {
  const branchIds = React.useMemo(() => collectBranches(map), [map]);
  const [closed, setClosed] = React.useState<ReadonlySet<string>>(() => new Set());
  const toggle = (id: string) => setClosed((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const allOpen = closed.size === 0;
  const lessonCount = map.children.reduce((a, m) => a + m.children.length, 0);
  const ideaCount = map.children.reduce((a, m) => a + m.children.reduce((b, l) => b + l.children.length, 0), 0);

  return (
    <div className="space-y-4" data-testid="mind-map">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-fg-muted">
          {map.children.length} {map.children.length === 1 ? 'módulo' : 'módulos'} · {lessonCount} {lessonCount === 1 ? 'aula' : 'aulas'}
          {ideaCount > 0 ? ` · ${ideaCount} ${ideaCount === 1 ? 'ideia-chave' : 'ideias-chave'}` : ''}
        </p>
        <button type="button" onClick={() => setClosed(allOpen ? new Set(branchIds) : new Set())} className={toolBtn} aria-controls={`${idPrefix}-arvore`}>
          {allOpen ? <ChevronsDownUp className="size-4" aria-hidden="true" /> : <ChevronsUpDown className="size-4" aria-hidden="true" />}
          {allOpen ? 'Fechar tudo' : 'Abrir tudo'}
        </button>
      </div>

      <div id={`${idPrefix}-arvore`} className="overflow-x-auto rounded-[18px] border border-line bg-surface p-4 sm:p-6">
        <p className="inline-flex max-w-full items-center rounded-full bg-accent-fill px-4 py-2 text-base font-semibold leading-snug text-accent-fill-fg [overflow-wrap:anywhere]">{map.label}</p>
        {map.children.length > 0 && (
          <ul className="ml-4 mt-2 space-y-3 border-l-2 border-line pl-5 sm:ml-6 sm:pl-7" aria-label={`Módulos de ${map.label}`}>
            {map.children.map((mod, mi) => (
              <Branch key={mod.id} node={mod} level={1} index={mi + 1} closed={closed} toggle={toggle} lessonHrefs={lessonHrefs} idPrefix={idPrefix} />
            ))}
          </ul>
        )}
      </div>

      {showOutline && (
        <details className="rounded-[14px] border border-line bg-surface px-4 py-1">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-fg">Ver como lista de tópicos</summary>
          <div className="pb-4">
            <MindMapOutlineList map={map} lessonHrefs={lessonHrefs} />
          </div>
        </details>
      )}
    </div>
  );
}

function Branch({ node, level, index, closed, toggle, lessonHrefs, idPrefix }: { node: MindMapNode; level: 1 | 2; index: number; closed: ReadonlySet<string>; toggle: (id: string) => void; lessonHrefs?: Readonly<Record<string, string>>; idPrefix: string }) {
  const hasChildren = node.children.length > 0;
  const open = hasChildren && !closed.has(node.id);
  const childrenId = `${idPrefix}-${node.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const href = level === 2 && node.lessonId ? lessonHrefs?.[node.lessonId] : undefined;
  const label = level === 1 ? `Módulo ${index} · ${node.label}` : node.label;

  return (
    <li className="relative before:absolute before:-left-5 before:top-5 before:h-0.5 before:w-4 before:bg-line sm:before:-left-7 sm:before:w-6">
      <div className="flex min-w-0 items-start gap-1.5">
        {hasChildren ? (
          <button type="button" onClick={() => toggle(node.id)} aria-expanded={open} aria-controls={childrenId} className={toggleBtn}>
            <ChevronRight className={cn('size-4 transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden="true" />
            <span className="sr-only">{open ? 'Fechar' : 'Abrir'} {label}</span>
          </button>
        ) : (
          <span aria-hidden="true" className="size-11 shrink-0" />
        )}
        {href ? (
          <Link href={href} className={cn(chip(level), 'text-accent-strong underline-offset-4 hover:underline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent')}>
            {label}
          </Link>
        ) : (
          <span className={chip(level)}>{label}</span>
        )}
      </div>
      {open && (
        <ul id={childrenId} className={cn('mt-2 space-y-2 border-l-2 border-line', 'ml-[21px] pl-5 sm:pl-7')}>
          {level === 1
            ? node.children.map((lesson, li) => <Branch key={lesson.id} node={lesson} level={2} index={li + 1} closed={closed} toggle={toggle} lessonHrefs={lessonHrefs} idPrefix={idPrefix} />)
            : node.children.map((idea) => (
                <li key={idea.id} className="relative flex items-start gap-2 text-[15px] leading-snug text-fg before:absolute before:-left-5 before:top-3 before:h-0.5 before:w-4 before:bg-line sm:before:-left-7 sm:before:w-6">
                  <span aria-hidden="true" className="mt-2 size-1.5 shrink-0 rounded-full bg-accent-strong" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{idea.label}</span>
                </li>
              ))}
        </ul>
      )}
    </li>
  );
}

/** A árvore inteira como lista de tópicos aninhada (tudo aberto). Também usada na página de impressão. */
export function MindMapOutlineList({ map, lessonHrefs }: { map: MindMapNode; lessonHrefs?: Readonly<Record<string, string>> }) {
  return (
    <div className="text-[15px] leading-relaxed text-fg">
      <p className="font-semibold">{map.label}</p>
      <ul className="mt-1 list-disc space-y-2 pl-5">
        {map.children.map((mod, mi) => (
          <li key={mod.id}>
            <span className="font-semibold">Módulo {mi + 1} · {mod.label}</span>
            {mod.children.length > 0 && (
              <ul className="mt-1 list-[circle] space-y-1 pl-5">
                {mod.children.map((lesson) => {
                  const href = lesson.lessonId ? lessonHrefs?.[lesson.lessonId] : undefined;
                  return (
                    <li key={lesson.id}>
                      {href ? <Link href={href} className="text-accent-strong underline underline-offset-4">{lesson.label}</Link> : <span>{lesson.label}</span>}
                      {lesson.children.length > 0 && (
                        <ul className="mt-1 list-[square] space-y-0.5 pl-5 text-fg-muted">
                          {lesson.children.map((idea) => <li key={idea.id}>{idea.label}</li>)}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function collectBranches(map: MindMapNode): string[] {
  const out: string[] = [];
  for (const mod of map.children) {
    if (mod.children.length) out.push(mod.id);
    for (const lesson of mod.children) if (lesson.children.length) out.push(lesson.id);
  }
  return out;
}

function chip(level: 1 | 2) {
  return level === 1
    ? 'mt-1 inline-block min-w-0 rounded-[12px] bg-surface-2 px-3 py-2 text-base font-semibold leading-snug text-fg [overflow-wrap:anywhere]'
    : 'mt-1.5 inline-block min-w-0 rounded-[10px] border border-line px-3 py-1.5 text-[15px] font-medium leading-snug text-fg [overflow-wrap:anywhere]';
}

const toggleBtn = cn(
  'grid size-11 shrink-0 place-items-center rounded-[10px] text-fg-muted',
  'hover:bg-fg/5 hover:text-fg focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent',
);

const toolBtn = cn(
  'inline-flex min-h-11 items-center gap-1.5 rounded-[12px] border border-line-strong px-3.5 text-sm font-medium text-fg',
  'hover:border-fg/40 hover:bg-fg/5 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent',
);
