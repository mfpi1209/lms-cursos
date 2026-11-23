'use client';

import * as React from 'react';
import { formatPodcastDuration, PODCAST_VIDEO_RULES } from '@lms/course-schema';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CutStrip } from './cut-strip';
import { pct, usd } from './format';
import { Notice } from './step';
import type { PublicJob } from './types';

function Measure({ label, value, goal, ok }: { label: string; value: string; goal?: string; ok?: boolean }) {
  return (
    <div>
      <dt className="text-fg-muted">{label}</dt>
      <dd className={cn('font-semibold', ok === undefined ? 'text-fg' : ok ? 'text-success' : 'text-paid')}>
        {value}
        {goal && <span className="font-normal text-fg-muted"> (meta {goal})</span>}
      </dd>
    </div>
  );
}

/** Passo "Prévia e etapa 2": prévia de montagem, plano de cortes, medidas e a segunda aprovação. */
export function ReviewStep({ job, canEdit, busy, onApprove, onDiscard }: {
  job: PublicJob;
  canEdit: boolean;
  busy: string | null;
  onApprove: () => void;
  onDiscard: () => void;
}) {
  const cut = job.cut;
  const q = job.videoQuote;
  const R = PODCAST_VIDEO_RULES;
  const free = job.simulated;
  return (
    <div className="space-y-5">
      {job.previewAssetId ? (
        <figure className="space-y-2">
          <video controls preload="metadata" src={`/api/assets/${job.previewAssetId}`} className="aspect-video w-full rounded-xl bg-black" data-testid="podcast-video-preview" />
          <figcaption className="text-sm text-fg-muted">{free ? 'Prévia do ensaio: sem som, com cartões no lugar dos apresentadores. Serve para ver o ritmo dos cortes.' : 'Prévia da montagem: o som é o de verdade; no lugar dos apresentadores há cartões. Serve para ver o ritmo dos cortes antes de pagar o vídeo.'}</figcaption>
        </figure>
      ) : (
        <Notice>A prévia ainda não está disponível.</Notice>
      )}

      {cut && (
        <section className="space-y-3" aria-label="Plano de cortes">
          <h3 className="text-base font-semibold">Plano de cortes</h3>
          <CutStrip shots={cut.shots} duration={cut.duration} names={{ A: job.presenters.A.name, B: job.presenters.B.name }} />
          <dl className="grid gap-3 text-sm sm:grid-cols-3">
            <Measure label="Close de quem fala" value={pct(cut.stats.speakerCloseShare)} goal={`${pct(R.speakerCloseMinShare)} a ${pct(R.speakerCloseMaxShare)}`} ok={cut.stats.speakerCloseShare >= R.speakerCloseMinShare - 0.005 && cut.stats.speakerCloseShare <= R.speakerCloseMaxShare + 0.005} />
            {job.wide !== 'none' && <Measure label="Plano aberto" value={pct(cut.stats.wideShare)} goal={`10% a ${pct(R.wideMaxShare)}`} ok={cut.stats.wideShare >= 0.095 && cut.stats.wideShare <= R.wideMaxShare + 0.005} />}
            <Measure label="Reações" value={String(cut.stats.reactions)} />
            <Measure label="Planos" value={String(cut.stats.shots)} />
            <Measure label="Duração" value={formatPodcastDuration(cut.duration)} />
          </dl>
          {cut.notes.length > 0 && (
            <ul className="space-y-1 text-sm" aria-label="Observações do plano de cortes">
              {cut.notes.map((n, i) => <li key={i} className="rounded-lg bg-paid-soft px-3 py-2 text-paid">{n}</li>)}
            </ul>
          )}
        </section>
      )}

      <section className="space-y-3 rounded-xl border border-paid/30 bg-paid-soft/40 p-4 text-sm" aria-label="Orçamento do vídeo">
        <h3 className="text-base font-semibold text-fg">Etapa 2, o vídeo</h3>
        {q ? (
          <ul className="space-y-1 text-fg">
            <li>{formatPodcastDuration(q.takeSeconds)} de imagem dos apresentadores{free ? ' (no ensaio, cartões)' : ' no HeyGen'}{job.takes.reused ? ` (${job.takes.reused} ${job.takes.reused === 1 ? 'tomada já existe' : 'tomadas já existem'}, sem custo)` : ''}</li>
            {q.wideBankSeconds > 0 && <li>Clipe da dupla: {Math.round(q.wideBankSeconds)} s ({free ? 'sem custo' : usd(q.wideUsd)})</li>}
            <li>Valor exato do vídeo: <span className="font-semibold">{free ? 'sem custo' : usd(q.totalUsd)}</span></li>
            {!free && <li className="text-fg-muted">O áudio já foi gravado{job.costActualUsd !== null ? ` (${usd(job.costActualUsd)})` : ''}.</li>}
          </ul>
        ) : (
          <p className="text-fg-muted">O orçamento do vídeo ainda está sendo calculado.</p>
        )}
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button variant="paid" onClick={onApprove} disabled={busy !== null || !q} data-testid="podcast-video-approve-video">
              {busy === 'approve' ? 'Aprovando…' : free ? (job.rehearsal ? 'Montar o ensaio (sem custo)' : 'Gerar o vídeo (demonstração, sem custo)') : `Aprovar e gerar o vídeo (${usd(q?.totalUsd ?? 0)})`}
            </Button>
            <Button variant="ghost" onClick={onDiscard} disabled={busy !== null} data-testid="podcast-video-cancel">
              {busy === 'cancel' ? 'Descartando…' : 'Descartar'}
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}
