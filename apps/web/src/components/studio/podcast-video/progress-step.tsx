'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/utils';
import { phaseLabel, rehearsalLabel, usd, WORKING_STATUSES } from './format';
import { Notice } from './step';
import type { PublicJob } from './types';

/** Passo "Andamento": fase em palavras simples, cancelar, falha com retomada (ou o aviso de que não dá). */
export function ProgressStep({ job, canEdit, busy, onCancel, onResume }: {
  job: PublicJob;
  canEdit: boolean;
  busy: string | null;
  onCancel: () => void;
  onResume: () => void;
}) {
  const working = WORKING_STATUSES.has(job.status);
  const tag = rehearsalLabel(job);
  const total = job.takes.total;
  const progress = job.phase === 'recording' ? (job.parts.total ? job.parts.recorded / job.parts.total : 0) : job.phase === 'generating' && total ? job.takes.completed / total : null;
  return (
    <div className="space-y-3 text-sm" role="status" aria-live="polite" data-testid="podcast-video-progress">
      <p className="text-base font-medium text-fg">
        {job.status === 'failed' ? 'A produção parou com erro' : job.status === 'canceled' ? 'Produção cancelada' : phaseLabel(job)}
      </p>
      {progress !== null && working && (
        <div className="h-2 w-full overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
          <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      )}
      <p className="text-fg-muted">
        Aprovada em {formatDate(job.approvedAt)} · {job.presenters.A.name} e {job.presenters.B.name}
        {tag ? ` · ${tag}` : ''}
        {!job.simulated && job.costEstimatedUsd ? ` · aprovado até agora: ${usd(job.costEstimatedUsd)}` : ''}
      </p>
      {working && <p className="text-fg-muted">A tela se atualiza sozinha. Pode sair e voltar depois: a produção continua.</p>}
      {working && !job.simulated && <p className="text-fg-muted">Cancelar impede novos pedidos. O que já foi pedido ao ElevenLabs ou ao HeyGen é cobrado mesmo assim, e fica guardado para uma retomada.</p>}
      {job.lastError && <Notice tone={job.status === 'failed' ? 'danger' : 'paid'}>{job.lastError}</Notice>}
      {job.status === 'failed' && !job.resumable && (
        <Notice tone="danger" role="alert">
          Esta produção não pode ser retomada: algo foi cobrado e o arquivo não ficou guardado. Antes de produzir de novo, peça para conferirem as contas do ElevenLabs e do HeyGen.
        </Notice>
      )}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          {working && (
            <Button variant="ghost" size="sm" onClick={onCancel} disabled={busy !== null} data-testid="podcast-video-cancel">
              {busy === 'cancel' ? 'Cancelando…' : 'Cancelar'}
            </Button>
          )}
          {!working && job.resumable && (job.status === 'failed' || job.status === 'canceled') && (
            <Button variant="paid" size="sm" onClick={onResume} disabled={busy !== null} data-testid="podcast-video-resume">
              {busy === 'resume' ? 'Retomando…' : 'Retomar (do que já está guardado)'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
