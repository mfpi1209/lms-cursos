'use client';

import * as React from 'react';
import { List, Network, Route } from 'lucide-react';
import type { MindMapNode } from '@lms/course-schema';
import { cn } from '@/lib/utils';
import { MindMapRadial, ProgressLegend } from './mind-map-radial';
import { MindMapTrail } from './mind-map-trail';
import { MindMapOutlineList, MindMapTree } from './mind-map-tree';
import type { LessonProgress } from './mind-map-radial-svg';

type ViewKind = 'mapa' | 'trilha' | 'lista';
/** Largura do bloco a partir da qual o padrão é o mapa radial; abaixo, a trilha. */
export const RADIAL_MIN_WIDTH = 768;

/**
 * As três vistas do mapa mental do aluno, com um seletor discreto "Mapa / Trilha / Lista". O padrão depende da
 * largura do BLOCO (não da tela): a partir de 768 px, o radial; abaixo, a trilha. Antes de medir (HTML do
 * servidor), a consulta de contêiner do CSS já mostra a vista certa. A lista (árvore que abre e fecha) é a versão
 * para leitor de tela: com o mapa ou a trilha na tela, a lista de tópicos continua no HTML, escondida só da vista.
 */
export function MindMapViews({ map, lessonHrefs, progress, idPrefix = 'mapa-mental' }: { map: MindMapNode; lessonHrefs?: Readonly<Record<string, string>>; progress?: Readonly<Record<string, LessonProgress>>; idPrefix?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [wide, setWide] = React.useState<boolean | null>(null);
  const [chosen, setChosen] = React.useState<ViewKind | null>(null);

  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWide(el.clientWidth >= RADIAL_MIN_WIDTH));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const auto: ViewKind | null = wide == null ? null : wide ? 'mapa' : 'trilha';
  const view = chosen ?? auto;
  // sem medida ainda: as duas vistas no HTML e a consulta de contêiner escolhe (sem pular na tela)
  const showMapa = view === 'mapa' || view == null;
  const showTrilha = view === 'trilha' || view == null;

  const opts: { kind: ViewKind; label: string; Icon: typeof Network }[] = [
    { kind: 'mapa', label: 'Mapa', Icon: Network },
    { kind: 'trilha', label: 'Trilha', Icon: Route },
    { kind: 'lista', label: 'Lista', Icon: List },
  ];

  return (
    <div ref={ref} className="@container space-y-3" data-testid="mind-map-views">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Ver o mapa mental como" className="inline-flex rounded-full border border-line bg-surface p-1">
          {opts.map(({ kind, label, Icon }) => {
            const on = view === kind;
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={on}
                onClick={() => setChosen(kind)}
                className={cn(
                  'inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold',
                  'focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent',
                  on ? 'bg-fg text-surface' : 'text-fg-muted hover:bg-fg/5 hover:text-fg',
                  // antes de medir, o botão da vista que o CSS mostra fica marcado
                  view == null && kind === 'mapa' && '@3xl:bg-fg @3xl:text-surface',
                  view == null && kind === 'trilha' && 'bg-fg text-surface @3xl:bg-transparent @3xl:text-fg-muted',
                )}
                data-testid={`mind-map-view-${kind}`}
              >
                <Icon className="size-4" aria-hidden="true" />
                {label}
              </button>
            );
          })}
        </div>
        {progress && showMapa && <ProgressLegend className={cn(view == null && 'hidden @3xl:flex')} />}
      </div>

      {showMapa && (
        <div className={cn(view == null && 'hidden @3xl:block')}>
          <MindMapRadial map={map} lessonHrefs={lessonHrefs} progress={progress} idPrefix={idPrefix} />
        </div>
      )}
      {showTrilha && (
        <div className={cn(view == null && '@3xl:hidden')}>
          <MindMapTrail map={map} lessonHrefs={lessonHrefs} progress={progress} idPrefix={idPrefix} />
        </div>
      )}
      {view === 'lista' && <MindMapTree map={map} lessonHrefs={lessonHrefs} idPrefix={idPrefix} />}

      {view === 'mapa' && (
        <div className="sr-only">
          <h3>O mapa mental em lista</h3>
          <MindMapOutlineList map={map} />
        </div>
      )}
    </div>
  );
}
