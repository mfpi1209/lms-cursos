'use client';

import * as React from 'react';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox, Input } from '@/components/ui/input';
import type { StylingCatalog } from '@/server/presenter-generation';

/**
 * Produção do visual do apresentador real (o "modo vaidade"): roupa, cabelo, barba, maquiagem, luz e retoque, em
 * listas fechadas. Cada opção é uma imagem paga: orçamento primeiro, aprovação explícita depois. As opções aparecem lado
 * a lado com o visual atual ("antes" e "depois"); usar uma exige marcar que a pessoa viu e aprovou. Na geração, as
 * câmeras saem do visual escolhido; num apresentador pronto ("Mudar o visual"), as câmeras são geradas de novo e o kit
 * só muda quando elas ficam prontas.
 */

export type { StylingCatalog };

export interface StylingViewClient {
  mode: 'initial' | 'restyle';
  phase: 'choosing' | 'skipped' | 'chosen';
  round: number;
  beforeUrl?: string;
  request?: { options: { outfit: string; color?: string; hair: string; beard: string; makeup: string; lighting: string; skin: string; note?: string }; summary: string; count: number };
  looks: Array<{ id: string; name: string; status: string; previewUrl?: string; error?: string }>;
  chosenId?: string;
  cameras?: Array<{ id: string; name: string; zone?: string; status: string; previewUrl?: string }>;
  error?: string;
  busy: boolean;
  approvedAt?: string;
}

interface Options {
  outfit: string;
  color: string;
  hair: string;
  beard: string;
  makeup: string;
  lighting: string;
  skin: string;
  note: string;
}

interface StylingQuote {
  simulated: boolean;
  mode: 'initial' | 'restyle';
  count: number;
  summary: string;
  estimate: { heygenCredits: number; usd: number; note: string };
  cameras: { heygenCredits: number; usd: number } | null;
  budget: { limitUsd: number | null; spentUsd: number; remainingUsd: number | null; exceeded: boolean } | null;
}

const DEFAULTS: Options = { outfit: 'keep', color: 'navy', hair: 'keep', beard: 'keep', makeup: 'keep', lighting: 'keep', skin: 'none', note: '' };
const STATUS_PT: Record<string, string> = { waiting: 'na fila', generating: 'gerando…', ready: 'pronta', failed: 'não veio' };
const ZONE_LABEL: Record<string, string> = { left: 'Esquerda', right: 'Direita', center: '3/4' };
const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const usd = (n: number) => `US$ ${n.toFixed(2).replace('.', ',')}`;
const day = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' });

function payload(o: Options) {
  return {
    outfit: o.outfit,
    ...(o.outfit !== 'keep' ? { color: o.color } : {}),
    hair: o.hair,
    beard: o.beard,
    makeup: o.makeup,
    lighting: o.lighting,
    skin: o.skin,
    ...(o.note.trim() ? { note: o.note.trim() } : {}),
  };
}

const noop = (o: Options) => o.outfit === 'keep' && o.hair === 'keep' && o.beard === 'keep' && o.makeup === 'keep' && o.lighting === 'keep' && o.skin === 'none' && !o.note.trim();

/** Grupo de escolha única com alvos de 44 px: cada opção é um rótulo clicável com o rádio dentro. */
function ChoiceGroup({ legend, name, value, onChange, options, hint }: { legend: string; name: string; value: string; onChange: (v: string) => void; options: Array<{ key: string; label: string }>; hint?: string }) {
  const hintId = hint ? `${name}-hint` : undefined;
  return (
    <fieldset className="space-y-2" aria-describedby={hintId}>
      <legend className="text-sm font-medium text-fg">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label
            key={o.key}
            className={cn(
              'inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-[14px] border px-3 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent',
              value === o.key ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-muted hover:border-fg/40',
            )}
          >
            <input type="radio" name={name} value={o.key} checked={value === o.key} onChange={() => onChange(o.key)} className="h-4 w-4 accent-accent" data-testid={`presenter-styling-${name}-${o.key}`} />
            {o.label}
          </label>
        ))}
      </div>
      {hint && <p id={hintId} className="text-xs text-fg-muted">{hint}</p>}
    </fieldset>
  );
}

function Preview({ url, alt, label, status }: { url?: string; alt: string; label: string; status?: string }) {
  return (
    <figure className="space-y-1.5">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt={alt} className="aspect-video w-full rounded-lg border border-line object-cover" loading="lazy" />
      ) : (
        <div className={cn('grid aspect-video w-full place-items-center rounded-lg border border-dashed text-xs', status === 'failed' ? 'border-danger/50 text-danger' : 'border-line text-fg-faint')}>{status ? STATUS_PT[status] ?? status : 'sem prévia'}</div>
      )}
      <figcaption className="text-sm">{label}</figcaption>
    </figure>
  );
}

export function PresenterStyling({
  captureId,
  name,
  consentName,
  catalog,
  mode,
  view,
  beforeUrl,
  onStatus,
  onRun,
  onClose,
}: {
  captureId: string;
  name: string;
  consentName: string;
  catalog: StylingCatalog;
  mode: 'initial' | 'restyle';
  /** produção gravada; só a do mesmo modo conta (a da geração não aparece numa troca nova) */
  view?: StylingViewClient;
  /** "antes" quando a produção ainda não tem um */
  beforeUrl?: string;
  onStatus: (s: unknown) => void;
  /** recomeça a consulta a cada 5 s (opções ou câmeras gerando); `retryFailed` pede de novo o que falhou */
  onRun: (retryFailed?: boolean) => void;
  /** fecha o painel (troca de visual ainda não aberta) */
  onClose?: () => void;
}) {
  const st = view?.mode === mode ? view : undefined;
  const [o, setO] = React.useState<Options>(() => ({ ...DEFAULTS, ...(st?.request?.options as Partial<Options> | undefined), note: st?.request?.options.note ?? '' }));
  const [count, setCount] = React.useState(1);
  const [quote, setQuote] = React.useState<StylingQuote | null>(null);
  const quoted = React.useRef('');
  const [selected, setSelected] = React.useState<string | null>(null);
  const [approved, setApproved] = React.useState(false);
  const [busy, setBusy] = React.useState<'quote' | 'request' | 'choose' | 'skip' | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const endpoint = `/api/library/presenter-captures/${captureId}/generation`;
  const key = JSON.stringify([payload(o), count]);
  const stale = quote !== null && quoted.current !== key;
  const set = (k: keyof Options) => (v: string) => setO((x) => ({ ...x, [k]: v }));
  const id = (s: string) => `presenter-styling-${s}`;

  const looks = st?.looks ?? [];
  const generating = looks.some((l) => l.status === 'generating');
  const choosing = !st || st.phase === 'choosing';
  const before = st?.beforeUrl ?? beforeUrl;
  const restyleCamsRunning = mode === 'restyle' && st?.phase === 'chosen';

  async function call<T>(what: NonNullable<typeof busy>, body: Record<string, unknown>, fallback: string): Promise<T | null> {
    setBusy(what);
    setError(null);
    try {
      const r = await api<T>(endpoint, { json: body });
      setBusy(null);
      return r;
    } catch (e) {
      setError(errText(e, fallback));
      setBusy(null);
      return null;
    }
  }

  async function calculate() {
    const r = await call<{ quote: StylingQuote }>('quote', { action: 'styling_quote', options: payload(o), count }, 'Não foi possível calcular o orçamento.');
    if (r) {
      quoted.current = key;
      setQuote(r.quote);
    } else setQuote(null);
  }

  async function request() {
    const r = await call<{ status: unknown }>('request', { action: 'styling_request', confirmPaid: true, options: payload(o), count }, 'Não foi possível pedir as opções.');
    if (!r) return;
    setQuote(null);
    setSelected(null);
    setApproved(false);
    onStatus(r.status);
    onRun();
  }

  async function choose() {
    if (!selected) return;
    const r = await call<{ status: unknown }>('choose', { action: 'styling_choose', optionId: selected, personApproved: approved, confirmPaid: mode === 'restyle' }, 'Não foi possível usar este visual.');
    if (!r) return;
    onStatus(r.status);
    onRun();
  }

  async function skip() {
    if (mode === 'restyle' && !st) {
      onClose?.();
      return;
    }
    const r = await call<{ status: unknown }>('skip', { action: 'styling_skip' }, mode === 'restyle' ? 'Não foi possível desistir da troca.' : 'Não foi possível seguir sem produção.');
    if (!r) return;
    onStatus(r.status);
    if (mode === 'initial') onRun();
    else onClose?.();
  }

  const title = mode === 'restyle' ? 'Mudar o visual' : 'Produção do visual';
  return (
    <section className="panel space-y-6 p-5 sm:p-6" aria-labelledby={id('title')} data-testid="presenter-styling-panel">
      <div className="space-y-1">
        <h2 id={id('title')} className="font-display text-lg font-semibold">{title}</h2>
        <p className="max-w-prose text-sm text-fg-muted">
          {mode === 'restyle'
            ? `Um visual novo de ${name}: a mesma pessoa, com outra roupa, cabelo ou luz. Ao usar um visual, as três câmeras do estúdio são geradas de novo; o instrutor e o kit da biblioteca só mudam quando elas ficarem prontas. A voz não muda.`
            : `Antes das câmeras do estúdio, ajuste o visual de ${name}: a mesma pessoa, com outra roupa, cabelo ou luz. Rosto, corpo, tom de pele e idade não mudam. Se preferir, siga sem produção.`}
        </p>
        {mode === 'restyle' && (
          <p className="max-w-prose text-sm text-fg-muted" data-testid="presenter-styling-courses-note">
            Cursos que já aplicaram o kit continuam com as câmeras antigas até o kit ser aplicado de novo.
          </p>
        )}
      </div>

      {choosing && !generating && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="space-y-5">
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium text-fg">Roupa</legend>
              {catalog.outfitGroups.map((g) => (
                <div key={g.label} className="space-y-1.5">
                  <p className="text-xs font-medium uppercase tracking-wide text-fg-faint">{g.label}</p>
                  <div className="flex flex-wrap gap-2">
                    {g.options.map((opt) => (
                      <label
                        key={opt.key}
                        className={cn(
                          'inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-[14px] border px-3 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent',
                          o.outfit === opt.key ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-muted hover:border-fg/40',
                        )}
                      >
                        <input type="radio" name={id('outfit')} value={opt.key} checked={o.outfit === opt.key} onChange={() => set('outfit')(opt.key)} className="h-4 w-4 accent-accent" data-testid={`presenter-styling-outfit-${opt.key}`} />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </fieldset>

            {o.outfit !== 'keep' && (
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium text-fg">Cor da roupa</legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {catalog.colors.map((c) => (
                    <label
                      key={c.key}
                      className={cn(
                        'flex min-h-11 cursor-pointer items-center gap-2 rounded-[14px] border px-3 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent',
                        o.color === c.key ? 'border-accent bg-accent-soft text-fg' : 'border-line-strong text-fg-muted hover:border-fg/40',
                      )}
                    >
                      <input type="radio" name={id('color')} value={c.key} checked={o.color === c.key} onChange={() => set('color')(c.key)} className="sr-only" data-testid={`presenter-styling-color-${c.key}`} />
                      <span aria-hidden className="h-5 w-5 shrink-0 rounded-full border border-line-strong" style={{ backgroundColor: c.swatch }} />
                      {c.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}

            <ChoiceGroup legend="Cabelo" name="hair" value={o.hair} onChange={set('hair')} options={catalog.hair} hint="Nunca muda a cor nem o comprimento." />
            <div className="grid gap-5 sm:grid-cols-2">
              <ChoiceGroup legend="Barba" name="beard" value={o.beard} onChange={set('beard')} options={catalog.beard} hint="Só para quem tem barba." />
              <ChoiceGroup legend="Maquiagem" name="makeup" value={o.makeup} onChange={set('makeup')} options={catalog.makeup} />
              <ChoiceGroup legend="Luz" name="lighting" value={o.lighting} onChange={set('lighting')} options={catalog.lighting} />
              <ChoiceGroup legend="Retoque de pele" name="skin" value={o.skin} onChange={set('skin')} options={catalog.skin} hint="Leve mantém a textura natural da pele." />
            </div>
            <div>
              <label htmlFor={id('note')} className="mb-2 block text-sm font-medium text-fg">
                Observação <span className="text-xs font-normal text-fg-muted">(opcional)</span>
              </label>
              <Input id={id('note')} value={o.note} onChange={(e) => set('note')(e.target.value)} maxLength={catalog.noteMax} aria-describedby={id('note-hint')} data-testid="presenter-styling-note" />
              <p id={id('note-hint')} className="mt-2 text-xs text-fg-muted">
                Um detalhe curto de roupa ou estilo, até {catalog.noteMax} caracteres ({o.note.length}/{catalog.noteMax}). Pedido sobre rosto, corpo, pele, idade ou óculos é recusado: a pessoa continua a mesma.
              </p>
            </div>
            <ChoiceGroup
              legend="Quantas opções"
              name="count"
              value={String(count)}
              onChange={(v) => setCount(Number(v))}
              options={Array.from({ length: catalog.maxOptions }, (_, i) => ({ key: String(i + 1), label: i === 0 ? '1 opção' : `${i + 1} opções` }))}
              hint="Cada opção é uma imagem paga no HeyGen."
            />
          </div>
          <aside className="space-y-2 lg:sticky lg:top-4 lg:self-start" aria-label="Visual atual">
            <Preview url={before} alt={`Visual atual de ${name}`} label={mode === 'restyle' ? 'Visual atual' : 'Avatar pela foto (antes)'} />
            {st?.approvedAt && <p className="text-xs text-fg-muted">Último visual aprovado pela pessoa em {day(st.approvedAt)}.</p>}
          </aside>
        </div>
      )}

      {choosing && !generating && (
        <div className="space-y-3">
          {(!quote || stale) && (
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="paid" onClick={() => void calculate()} disabled={busy !== null || noop(o)} data-testid="presenter-styling-quote">
                {busy === 'quote' ? 'Calculando…' : stale ? 'Calcular de novo' : looks.length ? 'Pedir outras opções' : 'Calcular orçamento'}
              </Button>
              {noop(o) && <p className="text-sm text-fg-muted">Escolha ao menos uma mudança.</p>}
            </div>
          )}
          {quote && !stale && (
            <div className="space-y-3 rounded-xl border border-paid/50 bg-paid-soft p-4 text-sm" role="region" aria-labelledby={id('quote-title')} data-testid="presenter-styling-quote-box">
              <p id={id('quote-title')} className="font-display text-base font-semibold text-paid">
                {quote.simulated ? 'Orçamento (modo de demonstração: nada será cobrado)' : 'Orçamento: cada opção é uma imagem paga'}
              </p>
              <ul className="space-y-1.5">
                <li><strong>Pedido:</strong> {quote.summary}.</li>
                <li>
                  <strong>Custo estimado:</strong> {quote.simulated ? usd(0) : `≈ ${quote.estimate.heygenCredits} ${quote.estimate.heygenCredits === 1 ? 'crédito' : 'créditos'} de API do HeyGen (${usd(quote.estimate.usd)})`}. {quote.estimate.note}
                </li>
                {quote.cameras && (
                  <li>Ao usar um visual, as {catalog.cameras} câmeras são geradas de novo: ≈ {quote.cameras.heygenCredits} créditos ({usd(quote.cameras.usd)}), confirmados na escolha.</li>
                )}
                {quote.budget && quote.budget.limitUsd !== null && (
                  <li className={cn(quote.budget.exceeded && 'font-medium text-danger')}>
                    <strong>Teto de 24 h:</strong> {usd(quote.budget.spentUsd)} já comprometidos de {usd(quote.budget.limitUsd)}.{quote.budget.exceeded ? ' Este pedido passaria do teto; será recusado.' : ''}
                  </li>
                )}
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button variant="paid" className="bg-paid font-semibold text-accent-fg hover:bg-paid hover:brightness-110" onClick={() => void request()} disabled={busy !== null || !!quote.budget?.exceeded} data-testid="presenter-styling-request">
                  {busy === 'request' ? 'Pedindo…' : quote.count === 1 ? 'Aprovar e gerar a opção' : `Aprovar e gerar ${quote.count} opções`}
                </Button>
                <Button variant="ghost" onClick={() => setQuote(null)} disabled={busy === 'request'}>Voltar</Button>
              </div>
            </div>
          )}
        </div>
      )}

      {looks.length > 0 && (
        <div className="space-y-4" data-testid="presenter-styling-options">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-display text-base font-semibold">Antes e depois</h3>
            {st?.request && <p className="text-xs text-fg-muted">Pedido: {st.request.summary}</p>}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Opções de visual">
            <Preview url={before} alt={`Visual atual de ${name}`} label="Antes" />
            {looks.map((l, i) => {
              const ready = l.status === 'ready';
              const isChosen = st?.chosenId === l.id;
              const isSelected = selected === l.id;
              return (
                <label
                  key={l.id}
                  className={cn(
                    'block space-y-1.5 rounded-xl border p-2 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent',
                    isSelected || isChosen ? 'border-accent bg-accent-soft' : 'border-transparent',
                    ready && choosing ? 'cursor-pointer' : 'cursor-default',
                  )}
                  data-testid={`presenter-styling-option-${i + 1}`}
                >
                  {l.previewUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={l.previewUrl} alt={`Opção ${i + 1} do visual de ${name}`} className="aspect-video w-full rounded-lg border border-line object-cover" loading="lazy" />
                  ) : (
                    <div className={cn('grid aspect-video w-full place-items-center rounded-lg border border-dashed text-xs', l.status === 'failed' ? 'border-danger/50 text-danger' : 'border-line text-fg-faint')}>{STATUS_PT[l.status] ?? l.status}</div>
                  )}
                  <span className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name={id('option')}
                      value={l.id}
                      checked={isSelected || isChosen}
                      disabled={!ready || !choosing}
                      onChange={() => {
                        setSelected(l.id);
                        setApproved(false);
                      }}
                      className="h-4 w-4 accent-accent"
                      data-testid={`presenter-styling-pick-${i + 1}`}
                    />
                    Depois: opção {i + 1} <span className="text-xs text-fg-muted">({isChosen ? 'em uso' : STATUS_PT[l.status] ?? l.status})</span>
                  </span>
                  {l.error && <span className="block text-xs text-danger">{l.error}</span>}
                </label>
              );
            })}
          </div>

          {choosing && selected && (
            <div className="space-y-3 rounded-xl border border-line p-4" role="group" aria-label="Aprovação do visual" data-testid="presenter-styling-approval">
              <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
                <Checkbox checked={approved} onChange={(e) => setApproved(e.target.checked)} className="mt-0.5" data-testid="presenter-styling-person-approved" />
                <span>
                  Confirmo que <strong>{consentName}</strong> viu e aprovou este visual.
                  <span className="block text-xs text-fg-muted">Fica registrado quem marcou e quando, com as opções usadas. Sem esta marcação, o visual não é usado.</span>
                </span>
              </label>
              {mode === 'restyle' && (
                <p className="rounded-lg bg-paid-soft px-3 py-2 text-sm text-fg">
                  Usar este visual gera de novo as {catalog.cameras} câmeras do estúdio (≈ {catalog.cameras} créditos de API do HeyGen{quote?.cameras ? `, ${usd(quote.cameras.usd)}` : ''}). Até elas ficarem prontas, o kit atual continua valendo.
                </p>
              )}
              <Button variant={mode === 'restyle' ? 'paid' : 'primary'} onClick={() => void choose()} disabled={!approved || busy !== null} data-testid="presenter-styling-use">
                {busy === 'choose' ? 'Salvando…' : 'Usar este visual'}
              </Button>
            </div>
          )}
        </div>
      )}

      {generating && <p className="text-sm text-fg-muted" aria-live="polite">Gerando as opções no HeyGen; leva perto de um minuto. Pode fechar a página e voltar depois.</p>}

      {restyleCamsRunning && st?.cameras && (
        <div className="space-y-3" data-testid="presenter-styling-cameras">
          <h3 className="font-display text-base font-semibold">Câmeras do visual novo</h3>
          <ol className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {st.cameras.map((c) => (
              <li key={c.id}>
                <Preview url={c.previewUrl} alt={`Câmera ${ZONE_LABEL[c.zone ?? ''] ?? c.name} do visual novo`} label={`Câmera ${ZONE_LABEL[c.zone ?? ''] ?? c.name} (${STATUS_PT[c.status] ?? c.status})`} status={c.status} />
              </li>
            ))}
          </ol>
          {st.error && (
            <div className="space-y-2">
              <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{st.error}</p>
              <Button variant="paid" size="sm" disabled={busy !== null} onClick={() => onRun(true)} data-testid="presenter-styling-retry">
                Pedir de novo a câmera que falhou
              </Button>
              <p className="text-xs text-fg-faint">Essa nova tentativa pode ser cobrada. O kit atual continua valendo.</p>
            </div>
          )}
        </div>
      )}

      <div aria-live="polite">{error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}</div>

      {choosing && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <Button variant="ghost" onClick={() => void skip()} disabled={busy !== null || generating} data-testid="presenter-styling-skip">
            {busy === 'skip' ? 'Salvando…' : mode === 'restyle' ? (st ? 'Desistir da troca' : 'Fechar') : 'Seguir sem produção'}
          </Button>
          <p className="text-xs text-fg-faint">
            {mode === 'restyle' ? 'O visual atual e o kit continuam como estão.' : 'As câmeras saem do avatar pela foto, como está.'}
          </p>
        </div>
      )}
    </section>
  );
}
