'use client';

import * as React from 'react';
import { formatPodcastDuration } from '@lms/course-schema';
import { Button } from '@/components/ui/button';
import { usd } from './format';
import { Notice } from './step';
import type { Quote } from './types';

/** Passo "Etapa 1, o áudio": orçamento e a primeira aprovação. */
export function AudioStep({ quote, canEdit, ready, busy, onQuote, onProduce, onDiscardQuote }: {
  quote: Quote | null;
  canEdit: boolean;
  /** dupla escolhida e válida */
  ready: boolean;
  busy: 'quote' | 'produce' | null;
  onQuote: () => void;
  onProduce: () => void;
  onDiscardQuote: () => void;
}) {
  if (!quote) {
    return (
      <div className="space-y-2">
        {!ready && <p className="text-sm text-fg-muted">Escolha os dois apresentadores e os visuais no passo 2 para calcular o orçamento.</p>}
        {canEdit && (
          <Button variant="paid" onClick={onQuote} disabled={!ready || busy !== null} data-testid="podcast-video-quote">
            {busy === 'quote' ? 'Calculando…' : 'Calcular orçamento'}
          </Button>
        )}
      </div>
    );
  }
  const free = quote.simulated;
  const over = !!quote.budget?.exceeded;
  return (
    <div className="space-y-3 rounded-xl border border-paid/30 bg-paid-soft/40 p-4 text-sm" data-testid="podcast-video-quote-box">
      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-fg-muted">Áudio: cobrado agora</dt>
          <dd className="text-lg font-semibold text-fg">{free ? 'Sem custo' : usd(quote.audioUsd)}</dd>
          <dd className="text-fg-muted">
            {quote.chargedChars.toLocaleString('pt-BR')} de {quote.totalChars.toLocaleString('pt-BR')} caracteres
            {quote.reusedParts ? ` · ${quote.reusedParts} ${quote.reusedParts === 1 ? 'parte já gravada' : 'partes já gravadas'} (sem custo)` : ''}
          </dd>
        </div>
        <div>
          <dt className="text-fg-muted">Vídeo: estimativa, cobrado só na etapa 2</dt>
          <dd className="text-lg font-semibold text-fg">{free ? 'Sem custo' : `cerca de ${usd(quote.videoEstimateUsd + quote.wideEstimateUsd)}`}</dd>
          <dd className="text-fg-muted">
            cerca de {formatPodcastDuration(quote.takeSeconds)} de imagem dos apresentadores{quote.wideEstimateUsd > 0 ? `, com o clipe da dupla (${usd(quote.wideEstimateUsd)})` : ''}. O valor exato aparece depois do áudio, antes de você aprovar.
          </dd>
        </div>
        <div>
          <dt className="text-fg-muted">Total estimado</dt>
          <dd className="font-semibold text-fg">{free ? 'Sem custo' : usd(quote.totalEstimateUsd)}</dd>
        </div>
        <div>
          <dt className="text-fg-muted">Duração estimada do episódio</dt>
          <dd className="font-semibold text-fg">{formatPodcastDuration(quote.estimatedSeconds)}</dd>
        </div>
      </dl>
      <p className="text-fg-muted">
        {quote.presenters.A.name} ({quote.presenters.A.lookLabel ?? 'visual escolhido'}) e {quote.presenters.B.name} ({quote.presenters.B.lookLabel ?? 'visual escolhido'})
        {quote.aiNoticeForced ? ' · aviso de IA ligado (pessoa real)' : ''}
      </p>
      {quote.rehearsal && <Notice>Ensaio: cartões no lugar dos apresentadores, sem som. Nada é cobrado.</Notice>}
      {quote.budget && quote.budget.limitUsd !== null && (
        <p className={over ? 'font-medium text-danger' : 'text-fg-muted'}>
          Teto de gastos das últimas 24 h: {usd(quote.budget.spentUsd)} de {usd(quote.budget.limitUsd)} já usados.
          {over ? ' O áudio passaria do teto: espere a janela de 24 h passar ou peça para aumentar o teto.' : ''}
        </p>
      )}
      {!over && quote.budgetTotal?.exceeded && (
        <Notice tone="paid">Somando a estimativa do vídeo, o teto de 24 h seria ultrapassado. O áudio pode ser gravado agora; a etapa 2 confere o teto de novo.</Notice>
      )}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button variant="paid" onClick={onProduce} disabled={busy !== null || over} data-testid="podcast-video-produce">
            {busy === 'produce' ? 'Começando…' : free ? (quote.rehearsal ? 'Fazer o ensaio (sem custo)' : 'Começar (demonstração, sem custo)') : `Aprovar e gravar o áudio (${usd(quote.audioUsd)})`}
          </Button>
          <Button variant="ghost" onClick={onDiscardQuote} disabled={busy !== null}>Descartar orçamento</Button>
        </div>
      )}
    </div>
  );
}
