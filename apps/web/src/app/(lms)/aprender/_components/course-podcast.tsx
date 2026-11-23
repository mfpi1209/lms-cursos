'use client';

import * as React from 'react';
import { Download, Pause, Play } from 'lucide-react';
import { PODCAST_SPEAKER_LABELS, type PodcastSpeaker } from '@lms/course-schema';
import { cn } from '@/lib/utils';

const SPEEDS = [1, 1.25, 1.5] as const;

function clock(s: number): string {
  const t = Math.max(0, Math.floor(Number.isFinite(s) ? s : 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

const speedLabel = (v: number) => `${v.toLocaleString('pt-BR')}×`;

/**
 * Bloco "Podcast do curso" da página do curso: uma conversa em torno de uma pergunta do público, respondida com o que
 * o curso ensina. A pergunta do episódio aparece como subtítulo quando existe (roteiros antigos não têm). Tocar e pausar, barra de tempo, velocidade (1×, 1,25×, 1,5×), a
 * transcrição num bloco que abre (quem fala como "Voz 1" e "Voz 2") e "Baixar MP3". O áudio vem da rota da matrícula,
 * que só serve à própria matrícula e à equipe. Só aparece quando a versão publicada tem áudio que bate com o roteiro.
 */
export function CoursePodcast({ enrollmentId, question, lines, durationSeconds }: { enrollmentId: string; question?: string | null; lines: ReadonlyArray<{ quem: PodcastSpeaker; texto: string }>; durationSeconds: number }) {
  const audioRef = React.useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = React.useState(false);
  const [time, setTime] = React.useState(0);
  const [duration, setDuration] = React.useState(durationSeconds);
  const [speed, setSpeed] = React.useState<number>(1);
  const [failed, setFailed] = React.useState(false);
  const src = `/api/enrollments/${enrollmentId}/podcast`;

  const toggle = async () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) {
      try {
        await a.play();
      } catch {
        setFailed(true);
      }
    } else a.pause();
  };

  const changeSpeed = (v: number) => {
    setSpeed(v);
    if (audioRef.current) audioRef.current.playbackRate = v;
  };

  return (
    <section id="podcast" aria-labelledby="podcast-heading" className="scroll-mt-6 space-y-4" data-testid="course-podcast">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="podcast-heading" className="text-[28px] leading-tight text-fg sm:text-[32px]">
            Podcast do curso
          </h2>
          {question && (
            <p className="mt-1 max-w-prose text-lg font-medium text-fg" data-testid="podcast-question">
              {question}
            </p>
          )}
          <p className="mt-1 max-w-prose text-[15px] text-fg-muted">Uma conversa em torno de uma pergunta do público, respondida com o que o curso ensina. Para ouvir no ônibus, na fila ou quando quiser revisar. {clock(durationSeconds)} de áudio.</p>
        </div>
        <a href={`${src}?download=1`} download className={btn} data-testid="podcast-download">
          <Download className="size-4" aria-hidden="true" />
          Baixar MP3<span className="sr-only"> do podcast do curso</span>
        </a>
      </div>

      <div className="space-y-4 rounded-[18px] border border-line bg-surface p-4 sm:p-5">
        <audio
          ref={audioRef}
          src={src}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => {
            if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) setDuration(e.currentTarget.duration);
            e.currentTarget.playbackRate = speed;
          }}
          onError={() => setFailed(true)}
        />
        <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
          <button
            type="button"
            onClick={() => void toggle()}
            className="grid size-12 shrink-0 place-items-center rounded-full bg-accent-fill text-accent-fill-fg hover:bg-accent-fill-strong focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent"
            aria-label={playing ? 'Pausar o podcast' : 'Tocar o podcast'}
            data-testid="podcast-play"
          >
            {playing ? <Pause className="size-5" aria-hidden="true" /> : <Play className="size-5 translate-x-px" aria-hidden="true" />}
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="w-11 text-right text-sm tabular-nums text-fg-muted" aria-hidden="true">{clock(time)}</span>
            <input
              type="range"
              min={0}
              max={Math.max(1, Math.round(duration))}
              step={1}
              value={Math.min(Math.round(time), Math.round(duration))}
              onChange={(e) => {
                const a = audioRef.current;
                if (a) a.currentTime = Number(e.target.value);
                setTime(Number(e.target.value));
              }}
              aria-label="Posição no podcast"
              aria-valuetext={`${clock(time)} de ${clock(duration)}`}
              className="h-11 min-w-0 flex-1 accent-accent"
            />
            <span className="w-11 text-sm tabular-nums text-fg-muted" aria-hidden="true">{clock(duration)}</span>
          </div>
          <div role="group" aria-label="Velocidade" className="flex shrink-0 gap-1">
            {SPEEDS.map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => changeSpeed(v)}
                aria-pressed={speed === v}
                className={cn('min-h-11 min-w-12 rounded-[10px] border px-2 text-sm tabular-nums', speed === v ? 'border-fg bg-fg text-bg' : 'border-line-strong text-fg hover:bg-fg/5')}
              >
                {speedLabel(v)}
              </button>
            ))}
          </div>
        </div>
        {failed && <p role="alert" className="text-sm text-danger">Não foi possível tocar o áudio agora. Tente de novo ou baixe o MP3.</p>}

        <details className="rounded-[12px] border border-line px-4 py-1">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-fg">Ler a transcrição</summary>
          <ol className="space-y-2 pb-4 text-[15px] leading-relaxed text-fg" data-testid="podcast-transcript">
            {lines.map((l, i) => (
              <li key={i}>
                <span className="font-semibold">{PODCAST_SPEAKER_LABELS[l.quem]}:</span> {l.texto.replace(/\[[a-z ]+\]\s*/gi, '')}
              </li>
            ))}
          </ol>
        </details>
      </div>
    </section>
  );
}

const btn = cn(
  'inline-flex min-h-11 items-center gap-1.5 rounded-[12px] border border-line-strong px-3.5 text-sm font-medium text-fg',
  'hover:border-fg/40 hover:bg-fg/5 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent',
);
