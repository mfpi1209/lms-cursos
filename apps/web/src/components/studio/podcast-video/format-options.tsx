'use client';

import * as React from 'react';
import { PODCAST_VIDEO_METHOD_LABELS, PODCAST_VIDEO_METHODS, PODCAST_VIDEO_WIDE_LABELS, PODCAST_VIDEO_WIDE_SOURCES, type PodcastVideoMethod, type PodcastVideoWideSource } from '@lms/course-schema';
import { Badge } from '@/components/ui/card';
import { Checkbox, Field, Select } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { Choice, Options } from './types';

const METHOD_HELP: Record<PodcastVideoMethod, string> = {
  tracks: 'Cada apresentador é gravado no episódio inteiro. Custa cerca do dobro, e depois dá para remontar à vontade.',
  clips: 'Só os trechos em que cada um aparece. Mais barato; remontar com outros cortes pode pedir imagens novas.',
};

const WIDE_HELP: Record<PodcastVideoWideSource, string> = {
  split: 'Os dois closes lado a lado. Sem custo a mais, e a boca acompanha a fala.',
  bank: 'Um clipe curto dos dois sentados à mesa, sem som. Pago à parte; usado só em pausas e risos.',
  none: 'Só os closes de quem fala e de quem ouve.',
};

function Choices<T extends string>({ name, legend, values, labels, help, value, disabled, onChange, extra }: {
  name: string;
  legend: string;
  values: readonly T[];
  labels: Record<T, string>;
  help: Record<T, string>;
  value: T;
  disabled?: boolean;
  onChange: (v: T) => void;
  extra?: Partial<Record<T, React.ReactNode>>;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm font-medium text-fg">{legend}</legend>
      {values.map((v) => {
        const id = `${name}-${v}`;
        return (
          <label
            key={v}
            htmlFor={id}
            className={cn(
              'flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent',
              value === v ? 'border-accent bg-accent/10' : 'border-line hover:border-line-strong',
              disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <input id={id} type="radio" name={name} className="mt-1 accent-accent" checked={value === v} disabled={disabled} onChange={() => onChange(v)} />
            <span className="space-y-0.5">
              <span className="flex flex-wrap items-center gap-2 font-medium text-fg">
                {labels[v]} {extra?.[v]}
              </span>
              <span className="block text-fg-muted">{help[v]}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function Toggle({ id, label, hint, checked, disabled, onChange, testId }: { id: string; label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; testId?: string }) {
  return (
    <div className="flex items-start gap-3">
      <Checkbox id={id} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5" aria-describedby={hint ? `${id}-hint` : undefined} data-testid={testId} />
      <div>
        <label htmlFor={id} className="text-sm font-medium text-fg">{label}</label>
        {hint && <p id={`${id}-hint`} className="text-sm text-fg-muted">{hint}</p>}
      </div>
    </div>
  );
}

/** Passo "Formato": método, plano aberto, opções e ensaio sem custo. */
export function FormatOptions({ choice, aiNoticeLocked, simulation, disabled, onChange }: {
  choice: Choice;
  aiNoticeLocked: boolean;
  simulation: boolean;
  disabled?: boolean;
  onChange: (patch: Partial<Omit<Choice, 'options'>> & { options?: Partial<Options> }) => void;
}) {
  return (
    <div className="space-y-6">
      <Choices
        name="podcast-video-method"
        legend="Como gravar os apresentadores"
        values={PODCAST_VIDEO_METHODS}
        labels={PODCAST_VIDEO_METHOD_LABELS}
        help={METHOD_HELP}
        value={choice.method}
        disabled={disabled}
        onChange={(method) => onChange({ method })}
      />
      <Choices
        name="podcast-video-wide"
        legend="Plano aberto (os dois na mesma imagem)"
        values={PODCAST_VIDEO_WIDE_SOURCES}
        labels={PODCAST_VIDEO_WIDE_LABELS}
        help={WIDE_HELP}
        value={choice.wide}
        disabled={disabled}
        onChange={(wide) => onChange({ wide })}
        extra={{ bank: <><Badge tone="warning">Pago</Badge><Badge tone="ai">Experimental</Badge></> }}
      />
      <div className="space-y-4">
        <Toggle
          id="podcast-video-reactions"
          label="Espiadas em quem ouve"
          hint="De vez em quando, 1 a 3 segundos no rosto de quem está ouvindo, como num programa de verdade."
          checked={choice.options.reactions}
          disabled={disabled}
          onChange={(reactions) => onChange({ options: { reactions } })}
        />
        <Toggle
          id="podcast-video-title-card"
          label="Letreiro com a pergunta"
          hint="A pergunta do episódio aparece escrita na abertura."
          checked={choice.options.titleCard}
          disabled={disabled}
          onChange={(titleCard) => onChange({ options: { titleCard } })}
        />
        <Toggle
          id="podcast-video-ai-notice"
          label="Aviso “Apresentadores gerados por IA”"
          hint={aiNoticeLocked ? 'Sempre ligado com pessoa real: a autorização assinada por ela promete este aviso nos vídeos.' : 'Um aviso discreto no vídeo dizendo que os apresentadores são gerados por inteligência artificial.'}
          checked={aiNoticeLocked || choice.options.aiNotice}
          disabled={disabled || aiNoticeLocked}
          onChange={(aiNotice) => onChange({ options: { aiNotice } })}
        />
        <div className="max-w-xs">
          <Field label="Qualidade da imagem" htmlFor="podcast-video-resolution">
            <Select id="podcast-video-resolution" value={choice.options.resolution} disabled={disabled} onChange={(e) => onChange({ options: { resolution: e.target.value as Options['resolution'] } })}>
              <option value="1080p">Alta (1080p)</option>
              <option value="720p">Normal (720p)</option>
            </Select>
          </Field>
        </div>
      </div>
      {!simulation && (
        <div className="rounded-xl border border-line bg-surface p-4">
          <Toggle
            id="podcast-video-rehearsal"
            label="Ensaio sem custo"
            hint="Faz tudo com cartões no lugar dos apresentadores e sem som, para ver o ritmo dos cortes. Nada é cobrado."
            checked={choice.rehearsal}
            disabled={disabled}
            onChange={(rehearsal) => onChange({ rehearsal })}
            testId="podcast-video-rehearsal"
          />
        </div>
      )}
    </div>
  );
}
