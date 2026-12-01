'use client';

import * as React from 'react';
import { ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/card';
import { Field, Select } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import type { PresenterChoice, PresenterOption } from './types';

const SLOT_LABEL = { A: 'Voz 1 (conduz a conversa)', B: 'Voz 2 (contraponto)' } as const;

/** Escolha do apresentador e do visual do close para uma das vozes do roteiro. */
export function PresenterPicker({
  slot,
  options,
  value,
  other,
  disabled,
  onChange,
}: {
  slot: 'A' | 'B';
  options: PresenterOption[];
  value: PresenterChoice | null;
  other: PresenterChoice | null;
  disabled?: boolean;
  onChange: (v: PresenterChoice | null) => void;
}) {
  const selectId = `podcast-video-presenter-${slot}`;
  const selected = value ? options.find((o) => o.key === value.key) : undefined;
  const otherOption = other ? options.find((o) => o.key === other.key) : undefined;
  const clash = selected && otherOption ? (selected.key === otherOption.key ? 'É o mesmo apresentador da outra voz.' : selected.voice.voiceId === otherOption.voice.voiceId ? 'Tem a mesma voz do outro apresentador.' : null) : null;

  return (
    <div className="space-y-4 rounded-xl border border-line bg-surface p-4">
      <Field label={SLOT_LABEL[slot]} htmlFor={selectId} hint={selected?.voice.voiceName ? `Voz: ${selected.voice.voiceName}` : undefined}>
        <Select
          id={selectId}
          value={value?.key ?? ''}
          disabled={disabled}
          onChange={(e) => {
            const o = options.find((x) => x.key === e.target.value);
            onChange(o && o.looks[0] ? { key: o.key, lookId: o.looks[0].lookId } : null);
          }}
          data-testid={`podcast-video-presenter-${slot}`}
        >
          <option value="">Escolha um apresentador</option>
          {options.map((o) => (
            <option key={o.key} value={o.key} disabled={!o.usable}>
              {o.name}
              {o.real ? ' (pessoa real)' : ''}
              {!o.usable && o.reason ? ` — ${o.reason}` : ''}
            </option>
          ))}
        </Select>
      </Field>
      {selected?.real && (
        <Badge tone="success">
          <ShieldCheck className="size-3.5" aria-hidden="true" /> Pessoa real, com autorização
        </Badge>
      )}
      {clash && (
        <p role="alert" className="text-sm text-danger">
          {clash} Escolha outro.
        </p>
      )}
      {selected && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-fg">Visual do close de {selected.name}</legend>
          <p className="text-sm text-fg-muted">Use um visual sentado, em close, com o cenário do próprio visual.</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {selected.looks.map((l) => {
              const checked = value?.lookId === l.lookId;
              const inputId = `${selectId}-${l.lookId}`;
              return (
                <label
                  key={l.lookId}
                  htmlFor={inputId}
                  className={cn(
                    'flex min-h-12 cursor-pointer items-center gap-3 rounded-lg border p-2 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent',
                    checked ? 'border-accent bg-accent/10' : 'border-line hover:border-line-strong',
                    disabled && 'cursor-not-allowed opacity-60',
                  )}
                >
                  <input
                    id={inputId}
                    type="radio"
                    name={`${selectId}-look`}
                    className="sr-only"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => onChange({ key: selected.key, lookId: l.lookId })}
                  />
                  {l.previewUrl ? (
                    // miniatura do visual (pode ser link do fornecedor; sem otimização de imagem)
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={l.previewUrl} alt="" className="size-12 shrink-0 rounded-md object-cover" loading="lazy" />
                  ) : (
                    <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-md bg-surface-2 text-xs text-fg-faint">
                      sem foto
                    </span>
                  )}
                  <span className="min-w-0 break-words">{l.label}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}
    </div>
  );
}
