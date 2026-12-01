'use client';

import * as React from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { applyKitToDocument, type Presentation } from '@lms/course-schema';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/card';
import { useDraft } from '@/components/studio/draft-provider';
import { captureCardNote, capturesWithoutKit, isKitSelected, libraryKitCards, type CaptureLite, type KitCard, type LibraryItem } from '@/components/studio/library/kit-cards';
import { realPresenterPath, sectionPath } from '@/components/studio/library/sections';
import { errorMessage } from './agent-api';

/**
 * "Da sua biblioteca": um cartão por kit (instrutor + estúdio + voz). Um clique aplica o kit inteiro no rascunho,
 * no navegador, com a mesma função pura do servidor (`applyKitToDocument`): entra no desfazer e no salvamento
 * automático, e nada é gerado nem cobrado.
 */
export function LibraryKits({ presentation, simulation }: { presentation: Presentation; simulation: boolean | null }) {
  const { document: doc, update, undo, canUndo } = useDraft();
  const [templates, setTemplates] = React.useState<LibraryItem[] | null>(null);
  const [captures, setCaptures] = React.useState<CaptureLite[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [applied, setApplied] = React.useState<{ key: string; name: string; changes: string[] } | null>(null);
  const [applyError, setApplyError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let alive = true;
    api<{ templates: LibraryItem[] }>('/api/library')
      .then((r) => alive && setTemplates(r.templates))
      .catch((e) => alive && setError(errorMessage(e, 'Não foi possível carregar a biblioteca')));
    // só quem edita vê os apresentadores reais (rosto e voz de uma pessoa); para os outros, a lista fica vazia
    api<{ captures: CaptureLite[] }>('/api/library/presenter-captures')
      .then((r) => alive && setCaptures(r.captures))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const cards = React.useMemo(() => (templates ? libraryKitCards(templates, simulation) : []), [templates, simulation]);
  const missing = React.useMemo(() => (templates ? capturesWithoutKit(captures, templates) : []), [templates, captures]);

  const apply = (card: KitCard) => {
    if (!card.resolved) return;
    setApplyError(null);
    try {
      const { changes } = applyKitToDocument(doc, card.resolved);
      const resolved = card.resolved;
      update((d) => {
        try {
          return applyKitToDocument(d, resolved).document;
        } catch {
          return d;
        }
      });
      setApplied({ key: card.key, name: card.presenterName, changes });
    } catch (e) {
      setApplied(null);
      setApplyError(e instanceof Error ? e.message : 'Não foi possível usar este kit.');
    }
  };

  return (
    <div className="space-y-3" data-testid="library-kits">
      <div>
        <h3 className="text-sm font-semibold text-fg">Da sua biblioteca</h3>
        <p className="mt-0.5 text-sm text-fg-muted">Kits prontos da equipe. Um clique troca instrutor, câmeras, voz, ambiente, marca e direção. Nada é gerado nem cobrado; dá para desfazer.</p>
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {!templates && !error && <p className="text-sm text-fg-muted">Carregando a biblioteca…</p>}
      {templates && cards.length === 0 && missing.length === 0 && (
        <p className="text-sm text-fg-muted" data-testid="library-kits-empty">
          A biblioteca ainda não tem kits prontos.{' '}
          <Link href={sectionPath('kit')} className="inline-flex min-h-11 items-center font-medium text-accent-strong hover:underline">Ver os kits da biblioteca</Link>
        </p>
      )}
      {(cards.length > 0 || missing.length > 0) && (
        <ul className="grid gap-3 @xl:grid-cols-2 @4xl:grid-cols-3 @6xl:grid-cols-4" aria-label="Kits da biblioteca">
          {cards.map((card) => (
            <KitCardItem key={card.key} card={card} selected={isKitSelected(card, presentation)} onApply={() => apply(card)} />
          ))}
          {missing.map((c) => (
            <li key={c.id} className="flex min-w-0 gap-3 rounded-2xl border border-dashed border-line-strong bg-surface-2 p-3" data-testid={`library-capture-${c.id}`} data-status={c.status}>
              <Thumb name={c.name} />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="break-words text-sm font-semibold text-fg">{c.name}</p>
                <Badge tone="brand">pessoa real</Badge>
                <p className="text-xs text-paid">{captureCardNote(c)}</p>
                <Link href={realPresenterPath(c.id)} className="inline-flex min-h-11 items-center text-sm font-medium text-accent-strong hover:underline" data-testid={`library-capture-link-${c.id}`}>
                  Abrir a página do apresentador
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div aria-live="polite">
        {applyError && <p role="alert" className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger">{applyError}</p>}
        {applied && (
          <div className="rounded-xl bg-success-soft px-3 py-2 text-sm" data-testid="library-kit-applied">
            <p>
              Kit de <strong>{applied.name}</strong> aplicado ao rascunho.
              {canUndo && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="inline-flex min-h-11 items-center font-medium text-accent-strong hover:underline"
                    onClick={() => {
                      undo();
                      setApplied(null);
                    }}
                    data-testid="library-kit-undo"
                  >
                    Desfazer
                  </button>
                </>
              )}
            </p>
            {applied.changes.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-xs text-fg-muted">
                {applied.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Thumb({ src, name }: { src?: string; name: string }) {
  return (
    <span className="relative block aspect-[3/4] w-16 shrink-0 self-start overflow-hidden rounded-xl bg-bg-2 ring-1 ring-line">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover object-top" />
      ) : (
        <span className="absolute inset-0 grid place-items-center bg-surface-2 font-display text-2xl font-bold text-accent" aria-hidden="true">
          {(name.trim()[0] ?? '?').toUpperCase()}
        </span>
      )}
    </span>
  );
}

function KitCardItem({ card, selected, onApply }: { card: KitCard; selected: boolean; onApply: () => void }) {
  const details = (
    <span className="min-w-0 flex-1 space-y-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="break-words text-sm font-semibold text-fg">{card.presenterName}</span>
        {card.realPersonCaptureId && (
          <Badge tone="brand" data-testid={`library-kit-real-${card.key}`}>pessoa real</Badge>
        )}
      </span>
      {card.role && <span className="block text-xs text-fg-muted">{card.role}</span>}
      <span className="block break-words text-xs text-fg-muted">
        {card.studioName}
        {card.voiceName ? ` · voz ${card.voiceName}` : ''}
      </span>
      <span className="block break-words text-[11px] text-fg-faint">{card.kitName}</span>
    </span>
  );

  if (card.status === 'ready') {
    return (
      <li className="min-w-0">
        <button
          type="button"
          aria-pressed={selected}
          onClick={onApply}
          data-testid={`library-kit-${card.key}`}
          data-status={card.status}
          data-selected={selected ? 'true' : undefined}
          className={cn(
            'flex h-full w-full min-w-0 gap-3 rounded-2xl border-2 bg-surface p-3 text-left transition-colors',
            selected ? 'border-accent bg-accent-soft/40' : 'border-line hover:border-line-strong',
          )}
        >
          <Thumb src={card.previewUrl} name={card.presenterName} />
          {details}
          {selected ? (
            <span className="inline-flex shrink-0 items-center gap-1 self-start text-xs font-semibold text-accent-strong">
              <Check className="h-3.5 w-3.5" aria-hidden="true" /> Em uso
            </span>
          ) : (
            <span className="shrink-0 self-start text-xs font-medium text-accent-strong">Usar</span>
          )}
        </button>
      </li>
    );
  }

  return (
    <li
      className={cn('flex min-w-0 gap-3 rounded-2xl border-2 bg-surface-2 p-3', card.status === 'demo' ? 'border-paid/40' : 'border-line')}
      data-testid={`library-kit-${card.key}`}
      data-status={card.status}
      data-selected={selected ? 'true' : undefined}
    >
      <Thumb src={card.previewUrl} name={card.presenterName} />
      <div className="min-w-0 flex-1 space-y-1">
        {details}
        {card.status === 'demo' ? (
          <>
            <p className="text-xs font-medium text-paid">Avatar de demonstração, não grava vídeo.</p>
            {card.realPersonPath && (
              <Link href={card.realPersonPath} className="inline-flex min-h-11 items-center text-sm font-medium text-accent-strong hover:underline" data-testid={`library-kit-generate-${card.key}`}>
                Gerar de verdade
              </Link>
            )}
          </>
        ) : (
          <p className="break-words text-xs text-paid">Incompleto: {(card.error ?? 'faltam peças na biblioteca').replace(/\.$/, '')}.</p>
        )}
      </div>
    </li>
  );
}
