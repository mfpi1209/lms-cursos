'use client';

import * as React from 'react';
import { Download } from 'lucide-react';
import { formatPodcastDuration } from '@lms/course-schema';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/input';
import { formatDate } from '@/lib/utils';
import { rehearsalLabel, usd } from './format';
import { Notice } from './step';
import type { PublicJob } from './types';

/** Passo "Episódio pronto": player, legenda, baixar, custo real e a remontagem sem custo. */
export function EpisodeStep({ job, canEdit, busy, blocked, onReshuffle }: {
  job: PublicJob;
  canEdit: boolean;
  busy: string | null;
  /** há outra produção aberta no curso (a remontagem espera) */
  blocked: boolean;
  onReshuffle: (options: { reactions: boolean; titleCard: boolean }) => void;
}) {
  const [reactions, setReactions] = React.useState(job.options.reactions);
  const [titleCard, setTitleCard] = React.useState(job.options.titleCard);
  React.useEffect(() => {
    setReactions(job.options.reactions);
    setTitleCard(job.options.titleCard);
  }, [job.id, job.options.reactions, job.options.titleCard]);
  const tag = rehearsalLabel(job);
  const src = job.outputAssetId ? `/api/assets/${job.outputAssetId}` : null;
  return (
    <div className="space-y-4" data-testid="podcast-video-episode">
      {tag && <Badge tone="ai">{tag}</Badge>}
      {src ? (
        <video controls preload="metadata" src={src} className="aspect-video w-full rounded-xl bg-black">
          {job.audio?.captionsAssetId && <track kind="captions" srcLang="pt-BR" label="Português" src={`/api/assets/${job.audio.captionsAssetId}`} default />}
        </video>
      ) : (
        <Notice>O arquivo do episódio não foi encontrado.</Notice>
      )}
      <dl className="grid gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-fg-muted">Duração</dt><dd className="font-semibold">{job.durationSeconds ? formatPodcastDuration(job.durationSeconds) : '—'}</dd></div>
        <div><dt className="text-fg-muted">Custo real (áudio + vídeo)</dt><dd className="font-semibold">{job.simulated ? 'Sem custo' : usd(job.costActualUsd)}</dd></div>
        <div><dt className="text-fg-muted">Pronto em</dt><dd className="font-semibold">{formatDate(job.finishedAt)}</dd></div>
      </dl>
      {src && (
        <a href={`${src}?download=1`} className="inline-flex min-h-11 items-center gap-2 rounded-[14px] border border-line-strong px-4 text-sm font-medium text-fg hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <Download className="size-4" aria-hidden="true" /> Baixar o episódio
        </a>
      )}
      {canEdit && (
        <div className="space-y-3 rounded-xl border border-line bg-surface p-4 text-sm">
          <h3 className="text-base font-semibold">Remontar com outros cortes</h3>
          <p className="text-fg-muted">
            Sorteia outro jeito de cortar, com as imagens que já existem. Sem custo.
            {job.method === 'clips' ? ' Como só foi gravado o que ia ao ar, os cortes novos ficam parecidos com os de agora.' : ''}
          </p>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex items-center gap-2">
              <Checkbox checked={reactions} onChange={(e) => setReactions(e.target.checked)} /> Espiadas em quem ouve
            </label>
            <label className="flex items-center gap-2">
              <Checkbox checked={titleCard} onChange={(e) => setTitleCard(e.target.checked)} /> Letreiro com a pergunta
            </label>
          </div>
          {blocked && <p className="text-fg-muted">Há outra produção em andamento neste curso; espere ela terminar para remontar.</p>}
          <Button variant="secondary" onClick={() => onReshuffle({ reactions, titleCard })} disabled={busy !== null || blocked} data-testid="podcast-video-reshuffle">
            {busy === 'edit' ? 'Pedindo…' : 'Remontar com outros cortes (sem custo)'}
          </Button>
          {job.edits > 0 && <p className="text-fg-muted">Já remontado {job.edits} {job.edits === 1 ? 'vez' : 'vezes'}.</p>}
        </div>
      )}
    </div>
  );
}
