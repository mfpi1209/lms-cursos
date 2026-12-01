'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { ApiError, api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { nextReaction, reactionsForLesson, settleReaction, type VideoReaction } from './video-reactions-state';

/*
 * "Joinha" nos vídeos: gostei / não gostei em cada cena com vídeo. O aluno só vê a própria marcação (nenhuma
 * contagem). O provedor carrega as marcações da matrícula uma vez por aula; sem matrícula (prévia e modo de teste
 * do estúdio) não há provedor ativo e os botões não aparecem.
 */

interface VideoReactionsValue {
  lessonId: string;
  reactions: Record<string, VideoReaction>;
  /** aviso discreto da última recusa do servidor, por cena */
  errors: Record<string, string>;
  toggle: (nodeId: string, clicked: VideoReaction) => void;
}

const VideoReactionsContext = createContext<VideoReactionsValue | null>(null);

export function VideoReactionsProvider({ enrollmentId, lessonId, children }: { enrollmentId?: string; lessonId: string; children: React.ReactNode }) {
  const [reactions, setReactions] = useState<Record<string, VideoReaction>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const current = useRef(reactions);
  current.current = reactions;
  const seqs = useRef<Record<string, number>>({});
  const timers = useRef<Record<string, number>>({});

  useEffect(() => {
    if (!enrollmentId) return;
    let alive = true;
    api<{ reactions: Array<{ lessonId: string; nodeId: string; value: VideoReaction }> }>(`/api/enrollments/${enrollmentId}/video-reactions`)
      .then((r) => {
        // um clique feito antes de a lista chegar manda sobre ela
        if (alive) setReactions((prev) => ({ ...reactionsForLesson(r.reactions, lessonId), ...prev }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enrollmentId, lessonId]);

  useEffect(() => {
    const t = timers.current;
    return () => Object.values(t).forEach((id) => window.clearTimeout(id));
  }, []);

  const showError = useCallback((nodeId: string, message: string) => {
    setErrors((e) => ({ ...e, [nodeId]: message }));
    window.clearTimeout(timers.current[nodeId]);
    timers.current[nodeId] = window.setTimeout(() => setErrors(({ [nodeId]: _, ...rest }) => rest), 6000);
  }, []);

  const toggle = useCallback(
    (nodeId: string, clicked: VideoReaction) => {
      if (!enrollmentId) return;
      const previous = current.current[nodeId] ?? null;
      const value = nextReaction(previous, clicked);
      const seq = (seqs.current[nodeId] ?? 0) + 1;
      seqs.current[nodeId] = seq;
      setReactions((s) => settleReaction(s, { nodeId, seq, latestSeq: seq, ok: true, previous, confirmed: value }));
      setErrors(({ [nodeId]: _, ...rest }) => rest);
      api<{ reaction: { value: VideoReaction | null } }>(`/api/enrollments/${enrollmentId}/video-reactions`, { method: 'PUT', json: { lessonId, nodeId, value } })
        .then((r) => setReactions((s) => settleReaction(s, { nodeId, seq, latestSeq: seqs.current[nodeId]!, ok: true, previous, confirmed: r.reaction.value })))
        .catch((e: unknown) => {
          setReactions((s) => settleReaction(s, { nodeId, seq, latestSeq: seqs.current[nodeId]!, ok: false, previous }));
          if (seq === seqs.current[nodeId]) showError(nodeId, e instanceof ApiError && e.status === 429 ? e.message : 'Não foi possível salvar sua opinião. Tente de novo.');
        });
    },
    [enrollmentId, lessonId, showError],
  );

  const value = useMemo<VideoReactionsValue | null>(() => (enrollmentId ? { lessonId, reactions, errors, toggle } : null), [enrollmentId, lessonId, reactions, errors, toggle]);
  return <VideoReactionsContext.Provider value={value}>{children}</VideoReactionsContext.Provider>;
}

const OPTIONS: Array<{ value: VideoReaction; label: string; Icon: typeof ThumbsUp; testId: string }> = [
  { value: 'up', label: 'Gostei', Icon: ThumbsUp, testId: 'video-reaction-up' },
  { value: 'down', label: 'Não gostei', Icon: ThumbsDown, testId: 'video-reaction-down' },
];

/**
 * Os dois botões, logo abaixo do vídeo. `tone="page"`: tokens da página (player clássico e celular do palco);
 * `tone="stage"`: dentro da barra de controles do palco, só ícone (o nome vai em `aria-label`).
 * Marcado = ícone preenchido + `aria-pressed` (não depende só da cor).
 */
export function VideoReactionButtons({ nodeId, tone = 'page', className }: { nodeId: string; tone?: 'page' | 'stage'; className?: string }) {
  const ctx = useContext(VideoReactionsContext);
  if (!ctx) return null;
  const current = ctx.reactions[nodeId] ?? null;
  const error = ctx.errors[nodeId];
  const stage = tone === 'stage';
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1', className)} data-testid="video-reactions">
      <div role="group" aria-label="Sua opinião sobre este vídeo" className="flex items-center gap-1">
        {OPTIONS.map(({ value, label, Icon, testId }) => {
          const pressed = current === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={pressed}
              aria-label={stage ? label : undefined}
              title={stage ? label : undefined}
              onClick={() => ctx.toggle(nodeId, value)}
              data-testid={testId}
              className={cn(
                'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-full text-sm font-medium transition-colors',
                stage
                  ? 'text-[var(--im-ctrl-fg)] hover:bg-[var(--im-ctrl-hover)] focus-visible:outline-3! focus-visible:outline-offset-0! focus-visible:outline-[var(--im-accent-ink)]!'
                  : cn(
                      'border px-4 focus-visible:outline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent',
                      pressed ? 'border-accent bg-accent-soft text-fg' : 'border-line text-fg-muted hover:border-line-strong hover:text-fg',
                    ),
              )}
            >
              <Icon className={cn(stage ? 'size-6' : 'h-5 w-5', pressed && 'fill-current')} strokeWidth={2} aria-hidden="true" />
              {!stage && <span>{label}</span>}
            </button>
          );
        })}
      </div>
      {error && (
        <p role="status" className={cn('text-sm', stage ? 'text-[var(--im-ctrl-muted)]' : 'text-fg-muted')} data-testid="video-reaction-error">
          {error}
        </p>
      )}
    </div>
  );
}
