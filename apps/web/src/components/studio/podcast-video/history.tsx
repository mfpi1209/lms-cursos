import * as React from 'react';
import { Badge } from '@/components/ui/card';
import { formatDate } from '@/lib/utils';
import { STATUS_LABEL, usd } from './format';
import type { PublicJob } from './types';

const TONE = { queued: 'neutral', running: 'brand', awaiting_approval: 'warning', succeeded: 'success', failed: 'danger', canceled: 'neutral' } as const;

/** Últimas produções do curso (rodapé). */
export function History({ jobs }: { jobs: PublicJob[] }) {
  if (!jobs.length) return null;
  return (
    <section className="space-y-3" aria-labelledby="podcast-video-history">
      <h2 id="podcast-video-history" className="text-lg">Últimas produções</h2>
      <ul className="divide-y divide-line rounded-xl border border-line text-sm">
        {jobs.map((j) => (
          <li key={j.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <span className="min-w-0">
              <span className="font-medium text-fg">{formatDate(j.createdAt)}</span>
              <span className="text-fg-muted"> · {j.presenters.A.name} e {j.presenters.B.name}</span>
              {j.rehearsal ? <span className="text-fg-muted"> · ensaio</span> : j.simulated ? <span className="text-fg-muted"> · simulado</span> : null}
            </span>
            <span className="flex items-center gap-3">
              {!j.simulated && <span className="text-fg-muted">{usd(j.costActualUsd ?? j.costEstimatedUsd)}</span>}
              <Badge tone={TONE[j.status]}>{STATUS_LABEL[j.status]}</Badge>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
