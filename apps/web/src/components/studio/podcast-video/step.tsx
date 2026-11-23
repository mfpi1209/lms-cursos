import * as React from 'react';
import { Check, Lock } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';

/**
 * Um passo numerado da tela. `locked` mostra só o título e a explicação de por que ainda não abriu; `done` marca o
 * número com um visto.
 */
export function Step({
  n,
  title,
  description,
  locked,
  done,
  children,
  testId,
}: {
  n: number;
  title: string;
  description?: React.ReactNode;
  locked?: string | null;
  done?: boolean;
  children?: React.ReactNode;
  testId?: string;
}) {
  const id = `podcast-video-step-${n}`;
  return (
    <li>
      <Card className={cn('space-y-4', locked && 'opacity-75')} aria-labelledby={id} data-testid={testId}>
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className={cn(
              'grid size-8 shrink-0 place-items-center rounded-full border text-sm font-semibold',
              done ? 'border-success/40 bg-success/10 text-success' : locked ? 'border-line text-fg-faint' : 'border-accent/50 text-fg',
            )}
          >
            {done ? <Check className="size-4" /> : locked ? <Lock className="size-3.5" /> : n}
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={id} className="text-xl">
              <span className="sr-only">Passo {n}: </span>
              {title}
            </h2>
            {description && <p className="mt-1 max-w-2xl text-sm text-fg-muted">{description}</p>}
          </div>
        </div>
        {locked ? <p className="text-sm text-fg-muted">{locked}</p> : children}
      </Card>
    </li>
  );
}

/** Aviso em caixa (mesmo visual dos avisos da tela do podcast). */
export function Notice({ tone = 'muted', children, role }: { tone?: 'muted' | 'paid' | 'danger' | 'success'; children: React.ReactNode; role?: 'alert' | 'status' }) {
  const cls = {
    muted: 'bg-surface-2 text-fg-muted',
    paid: 'bg-paid-soft text-paid',
    danger: 'border border-danger/30 bg-danger-soft text-danger',
    success: 'bg-success/10 text-success',
  }[tone];
  return (
    <p role={role} className={cn('rounded-lg px-3 py-2 text-sm', cls)}>
      {children}
    </p>
  );
}
