'use client';

import * as React from 'react';
import Link from 'next/link';
import { formatPodcastDuration } from '@lms/course-schema';
import { api, ApiError } from '@/lib/api';
import { Badge, Card } from '@/components/ui/card';
import { errorMessage } from '@/components/studio/wizard/agent-api';
import { AudioStep } from './audio-step';
import { EpisodeStep } from './episode-step';
import { FormatOptions } from './format-options';
import { OPEN_STATUSES, WORKING_STATUSES } from './format';
import { History } from './history';
import { PresenterPicker } from './presenter-picker';
import { ProgressStep } from './progress-step';
import { ReviewStep } from './review-step';
import { Notice, Step } from './step';
import type { Choice, PublicJob, Quote, StudioData } from './types';

const SCRIPT_LABEL = { none: 'Sem roteiro', pending: 'Roteiro a aprovar', approved: 'Roteiro aprovado' } as const;

const DEFAULT_CHOICE: Choice = {
  presenters: { A: null, B: null },
  method: 'tracks',
  wide: 'split',
  options: { reactions: true, aiNotice: false, titleCard: true, resolution: '1080p' },
  rehearsal: false,
};

type Busy = 'quote' | 'produce' | 'approve' | 'cancel' | 'resume' | 'edit' | null;

/**
 * Estúdio do podcast em vídeo: roteiro aprovado → dupla e câmeras → formato → etapa 1 (áudio, primeira aprovação) →
 * prévia e etapa 2 (vídeo, segunda aprovação) → andamento → episódio pronto. As rotas só calculam e gravam a
 * produção; quem chama ElevenLabs e HeyGen é o worker, depois de cada aprovação.
 */
export function PodcastVideoStudio({ courseId, canEdit }: { courseId: string; canEdit: boolean }) {
  const base = `/api/courses/${courseId}/podcast-video`;
  const [data, setData] = React.useState<StudioData | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [choice, setChoiceState] = React.useState<Choice>(DEFAULT_CHOICE);
  const [quote, setQuote] = React.useState<Quote | null>(null);
  const [busy, setBusy] = React.useState<Busy>(null);
  const [error, setError] = React.useState<string | null>(null);
  const suggested = React.useRef(false);

  const load = React.useCallback(async () => {
    try {
      const r = await api<StudioData>(base);
      setData(r);
      setLoadError(null);
      if (!suggested.current) {
        suggested.current = true;
        setChoiceState((c) => ({ ...c, presenters: { A: r.suggestion.A, B: r.suggestion.B } }));
      }
    } catch (e) {
      setLoadError(errorMessage(e, 'Não foi possível carregar o podcast em vídeo'));
    }
  }, [base]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const jobs = data?.jobs ?? [];
  const job: PublicJob | null = jobs[0] ?? null;
  const working = !!job && WORKING_STATUSES.has(job.status);
  const open = !!job && OPEN_STATUSES.has(job.status);
  const episode = jobs.find((j) => j.status === 'succeeded' && j.outputAssetId) ?? null;

  // atualiza a cada 3 s enquanto o servidor trabalha
  React.useEffect(() => {
    if (!working) return;
    const t = setTimeout(() => void load(), 3000);
    return () => clearTimeout(t);
  }, [working, job, load]);

  // qualquer mudança de escolha descarta o orçamento mostrado
  const setChoice = (fn: (c: Choice) => Choice) => {
    setChoiceState(fn);
    setQuote(null);
  };

  const presenters = data?.presenters ?? [];
  const optionOf = (key?: string) => presenters.find((p) => p.key === key);
  const pA = optionOf(choice.presenters.A?.key);
  const pB = optionOf(choice.presenters.B?.key);
  const aiNoticeLocked = !!(pA?.real || pB?.real);
  const pairReady = !!(pA?.usable && pB?.usable && pA.key !== pB.key && pA.voice.voiceId !== pB.voice.voiceId);

  const body = () => ({
    presenters: { A: choice.presenters.A, B: choice.presenters.B },
    method: choice.method,
    wide: choice.wide,
    options: { ...choice.options, aiNotice: aiNoticeLocked || choice.options.aiNotice },
    rehearsal: !data?.simulation && choice.rehearsal,
  });

  const run = async (kind: Exclude<Busy, null>, fn: () => Promise<void>, fallback: string) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CONFLICT') setQuote(null);
      setError(errorMessage(e, fallback));
      await load();
    } finally {
      setBusy(null);
    }
  };

  const calcQuote = () => run('quote', async () => setQuote(await api<Quote>(`${base}/quote`, { json: body() })), 'Não foi possível calcular o orçamento');
  const produce = () =>
    run(
      'produce',
      async () => {
        if (!quote) return;
        await api(`${base}/produce`, { json: { ...body(), scriptHash: quote.scriptHash, confirmPaid: true } });
        setQuote(null);
        await load();
      },
      'Não foi possível começar a produção',
    );
  const jobAction = (kind: 'cancel' | 'resume', id: string) =>
    run(kind, async () => {
      await api(`${base}/jobs/${id}/${kind}`, { method: 'POST' });
      await load();
    }, kind === 'cancel' ? 'Não foi possível cancelar' : 'Não foi possível retomar');
  const approveVideo = (j: PublicJob) =>
    run('approve', async () => {
      await api(`${base}/jobs/${j.id}/approve-video`, { json: { usd: j.videoQuote?.totalUsd ?? 0, confirmPaid: true } });
      await load();
    }, 'Não foi possível aprovar o vídeo');
  const reshuffle = (j: PublicJob, options: { reactions: boolean; titleCard: boolean }) =>
    run('edit', async () => {
      await api(`${base}/jobs/${j.id}/edit`, { json: { reshuffle: true, options } });
      await load();
    }, 'Não foi possível remontar');

  if (loadError && !data) return <Notice tone="danger" role="alert">{loadError}</Notice>;
  if (!data) return <p className="text-sm text-fg-muted" role="status">Carregando…</p>;

  const script = data.script;
  const approved = script.state === 'approved';
  const scriptHref = `/estudio/cursos/${courseId}/podcast`;
  const lockedNoScript = approved ? null : 'Abre quando o roteiro do podcast estiver aprovado (passo 1).';
  const lockedOpen = open ? 'Há uma produção em andamento. Estas escolhas valem para a próxima, depois que ela terminar ou for descartada.' : null;
  const usableCount = presenters.filter((p) => p.usable).length;

  return (
    <div className="space-y-6" data-testid="podcast-video-studio">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl">Podcast em vídeo</h2>
          <p className="mt-1 max-w-2xl text-sm text-fg-muted">
            O roteiro do podcast vira um programa de mesa com três câmeras: o close de cada apresentador e um plano aberto com os dois. A câmera segue quem fala, espia quem ouve e abre nos risos e nas viradas. Tudo é pago em duas etapas, cada uma com a sua aprovação: primeiro o áudio, depois o vídeo.
          </p>
        </div>
      </div>

      {data.simulation && <Notice>Modo de demonstração: tudo aqui é simulado e nada é cobrado. Os apresentadores aparecem como cartões e o som é silêncio.</Notice>}
      {error && <Notice tone="danger" role="alert">{error}</Notice>}

      <ol className="space-y-4" aria-label="Passos da produção">
        <Step n={1} title="Roteiro" done={approved} description="O vídeo usa o roteiro aprovado do podcast do curso." testId="podcast-video-script">
          <div className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={approved ? 'success' : script.state === 'pending' ? 'warning' : 'neutral'}>{SCRIPT_LABEL[script.state]}</Badge>
              {script.lines > 0 && <span className="text-fg-muted">{script.lines} falas · duração estimada {formatPodcastDuration(script.estimatedSeconds)}</span>}
            </div>
            {script.pergunta && (
              <p>
                <span className="text-fg-muted">Pergunta do episódio: </span>
                <span className="font-medium text-fg">{script.pergunta}</span>
              </p>
            )}
            {!approved && (
              <p className="text-fg-muted">
                {script.state === 'none' ? 'Este curso ainda não tem roteiro de podcast. Escreva e aprove o roteiro na tela do podcast.' : 'Aprove o roteiro na tela do podcast. Nada é produzido sem roteiro aprovado.'}
              </p>
            )}
            <Link href={scriptHref} className="inline-flex min-h-11 items-center font-medium text-accent-strong hover:underline">Abrir o roteiro</Link>
          </div>
        </Step>

        <Step n={2} title="Dupla e câmeras" done={approved && pairReady} locked={lockedNoScript ?? lockedOpen} description="Quem faz a Voz 1 e a Voz 2 do roteiro, e o visual de cada um no close.">
          {usableCount < 2 && (
            <Notice tone="paid">
              São precisos dois instrutores prontos na biblioteca, com voz do ElevenLabs e um visual pronto. Hoje há {usableCount === 0 ? 'nenhum' : 'só um'}.{' '}
              <Link href="/estudio/modelos" className="font-medium underline">Abrir a biblioteca</Link>
            </Notice>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            {(['A', 'B'] as const).map((slot) => (
              <PresenterPicker
                key={slot}
                slot={slot}
                options={presenters}
                value={choice.presenters[slot]}
                other={choice.presenters[slot === 'A' ? 'B' : 'A']}
                disabled={!canEdit || busy !== null}
                onChange={(v) => setChoice((c) => ({ ...c, presenters: { ...c.presenters, [slot]: v } }))}
              />
            ))}
          </div>
        </Step>

        <Step n={3} title="Formato" locked={lockedNoScript ?? lockedOpen} description="Como o episódio é gravado e montado. Mudar algo aqui pede um orçamento novo.">
          <FormatOptions
            choice={choice}
            aiNoticeLocked={aiNoticeLocked}
            simulation={data.simulation}
            disabled={!canEdit || busy !== null}
            onChange={(patch) => setChoice((c) => ({ ...c, ...patch, options: { ...c.options, ...(patch.options ?? {}) } }))}
          />
        </Step>

        <Step
          n={4}
          title="Etapa 1, o áudio"
          locked={lockedNoScript ?? lockedOpen}
          description="Grava a conversa com as duas vozes e prepara a prévia da montagem. Só o áudio é cobrado nesta etapa."
          testId="podcast-video-audio"
        >
          <AudioStep quote={quote} canEdit={canEdit} ready={pairReady} busy={busy === 'quote' || busy === 'produce' ? busy : null} onQuote={() => void calcQuote()} onProduce={() => void produce()} onDiscardQuote={() => setQuote(null)} />
        </Step>

        {job?.status === 'awaiting_approval' && (
          <Step n={5} title="Prévia e etapa 2, o vídeo" description="Confira o ritmo dos cortes na prévia. O vídeo só é gerado depois da sua aprovação." testId="podcast-video-review">
            <ReviewStep job={job} canEdit={canEdit} busy={busy} onApprove={() => void approveVideo(job)} onDiscard={() => void jobAction('cancel', job.id)} />
          </Step>
        )}

        {job && (working || job.status === 'failed' || job.status === 'canceled') && (
          <Step n={6} title="Andamento" testId="podcast-video-job">
            <ProgressStep job={job} canEdit={canEdit} busy={busy} onCancel={() => void jobAction('cancel', job.id)} onResume={() => void jobAction('resume', job.id)} />
          </Step>
        )}

        {episode && (
          <Step n={7} title="Episódio pronto" done description={episode.id === job?.id ? undefined : 'Este é o último episódio pronto; a produção mais recente está acima.'}>
            <EpisodeStep job={episode} canEdit={canEdit} busy={busy} blocked={open} onReshuffle={(o) => void reshuffle(episode, o)} />
          </Step>
        )}
      </ol>

      <Card className="space-y-2 text-sm text-fg-muted">
        <p className="font-medium text-fg">Como o custo funciona</p>
        <p>
          Etapa 1: o áudio é cobrado pelo número de caracteres do roteiro (partes já gravadas antes não são pagas de novo). Etapa 2: o vídeo é cobrado pelos segundos de imagem dos apresentadores. Cada etapa só começa depois de você aprovar o valor, e o teto de gastos das últimas 24 h vale para as duas.
        </p>
      </Card>

      <History jobs={jobs} />
    </div>
  );
}
