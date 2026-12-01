'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox, Field, fieldHintId, Input, Select } from '@/components/ui/input';
import { PresenterStyling, type StylingCatalog, type StylingViewClient } from './presenter-styling';
import { sectionPath } from './sections';

/**
 * Página de um apresentador real: gerar o avatar (HeyGen) e a voz clonada (ElevenLabs) a partir da captura
 * autorizada. É PAGO: o servidor calcula o orçamento antes, mostra o que sai da plataforma (uma foto e a amostra de
 * voz) e nada é pedido sem "Aprovar e gerar". O andamento fica gravado; fechar e voltar continua sem pagar de novo.
 * Com a produção do visual pedida, o andamento para depois do avatar pela foto e mostra o painel "Produção do visual";
 * num apresentador pronto, "Mudar o visual" abre o mesmo painel para trocar o visual.
 */

type Pronoun = 'she' | 'he' | 'they';
const ROLE_DEFAULT: Record<Pronoun, string> = { she: 'Sua orientadora', he: 'Seu orientador', they: 'Quem te orienta' };
const PRONOUN_LABEL: Record<Pronoun, string> = { she: 'Ela', he: 'Ele', they: 'Neutro' };
const POSE_PT: Record<string, string> = { front: 'de frente', three_quarter: 'de três quartos', profile_left: 'de perfil', profile_right: 'de perfil', up: 'com o rosto para cima', extra: 'extra' };
const STATUS_PT: Record<string, string> = { waiting: 'na fila', generating: 'gerando…', ready: 'pronta', failed: 'falhou' };
const ZONE_LABEL: Record<string, string> = { left: 'Esquerda', right: 'Direita', center: '3/4' };

export interface GenerationStatusView {
  captureId: string;
  name: string;
  status: 'awaiting_generation' | 'generating' | 'ready' | 'failed';
  step: 'idle' | 'character' | 'styling' | 'cameras' | 'voice' | 'done' | 'failed';
  simulated: boolean;
  presenterKey?: string;
  kitKey?: string;
  error?: string;
  notes: string[];
  base?: { status: string; previewUrl?: string };
  cameras: Array<{ id: string; name: string; zone?: string; status: string; previewUrl?: string }>;
  voice: { status: 'waiting' | 'ready'; requiresVerification?: boolean };
  styling?: StylingViewClient;
}

/** A tela continua consultando: geração andando (fora da espera pela produção) ou opções e câmeras do visual gerando. */
export function keepsPolling(s: GenerationStatusView): boolean {
  return (s.status === 'generating' && s.step !== 'styling') || !!s.styling?.busy;
}

interface Quote {
  simulated: boolean;
  name: string;
  presenterKey: string;
  kitKey: string;
  studio: string;
  cameras: Array<{ id: string; name: string; zone: string }>;
  looks: number;
  sends: { photoPose: string; photoUrl: string; photosKept: number; voiceSeconds: number; voiceTakes: number };
  consent: { name: string; at: string; termVersion: string; mode: 'self' | 'on_behalf' };
  estimate: { heygenCredits: number; usd: number; note: string; stylingPerOption: { heygenCredits: number; usd: number } };
  budget: { limitUsd: number | null; spentUsd: number; remainingUsd: number | null; exceeded: boolean } | null;
  copiesFrom: { key: string; name: string } | null;
  resume: GenerationStatusView | null;
}

export interface StudioOption {
  key: string;
  name: string;
  previewUrl: string | null;
}

const errText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);
const usd = (n: number) => `US$ ${n.toFixed(2).replace('.', ',')}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function PresenterGeneration({ captureId, name, consentName, studios, catalog, initial }: { captureId: string; name: string; consentName: string; studios: StudioOption[]; catalog: StylingCatalog; initial: GenerationStatusView }) {
  const [status, setStatus] = React.useState(initial);
  const [autoStart, setAutoStart] = React.useState(false);
  if (status.step === 'idle') {
    return (
      <GenerationForm
        captureId={captureId}
        name={name}
        studios={studios}
        onStarted={(s) => {
          setAutoStart(s.status === 'generating');
          setStatus(s);
        }}
      />
    );
  }
  return <GenerationProgress captureId={captureId} consentName={consentName} catalog={catalog} status={status} onStatus={setStatus} autoStart={autoStart} />;
}

function GenerationForm({ captureId, name, studios, onStarted }: { captureId: string; name: string; studios: StudioOption[]; onStarted: (s: GenerationStatusView) => void }) {
  const [pronoun, setPronoun] = React.useState<Pronoun>('she');
  const [role, setRole] = React.useState(ROLE_DEFAULT.she);
  const [roleTouched, setRoleTouched] = React.useState(false);
  const [studioKey, setStudioKey] = React.useState(studios[studios.length - 1]?.key ?? '');
  const [styling, setStyling] = React.useState(true);
  const [quote, setQuote] = React.useState<Quote | null>(null);
  const [busy, setBusy] = React.useState<'quote' | 'approve' | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const input = { role: role.trim(), pronoun, studioKey, styling };
  const ready = !!input.role && !!studioKey;
  const quoted = React.useRef('');
  const stale = quote !== null && quoted.current !== JSON.stringify(input);
  const studio = studios.find((s) => s.key === studioKey);
  const endpoint = `/api/library/presenter-captures/${captureId}/generation`;

  async function calculate() {
    setBusy('quote');
    setError(null);
    try {
      const r = await api<{ quote: Quote }>(endpoint, { json: { action: 'quote', ...input } });
      quoted.current = JSON.stringify(input);
      setQuote(r.quote);
    } catch (e) {
      setQuote(null);
      setError(errText(e, 'Não foi possível calcular o orçamento.'));
    }
    setBusy(null);
  }

  async function approve() {
    setBusy('approve');
    setError(null);
    try {
      const r = await api<{ status: GenerationStatusView }>(endpoint, { json: { action: 'approve', confirmPaid: true, ...input } });
      onStarted(r.status);
    } catch (e) {
      setError(errText(e, 'Não foi possível começar a geração.'));
      setBusy(null);
    }
  }

  if (!studios.length) {
    return (
      <section className="panel space-y-2 p-5 sm:p-6" aria-label="Gerar avatar e voz">
        <h2 className="font-display text-lg font-semibold">Gerar avatar e voz</h2>
        <p className="text-sm text-fg-muted">Falta um estúdio com zonas e imagem no workspace. As câmeras do apresentador são geradas dentro de um estúdio assim; crie ou importe um em Modelos › Estúdios.</p>
      </section>
    );
  }

  const id = (s: string) => `pg-${s}`;
  return (
    <section className="panel space-y-6 p-5 sm:p-6" aria-label="Gerar avatar e voz" data-testid="presenter-generation-form">
      <div className="space-y-1">
        <h2 className="font-display text-lg font-semibold">Gerar avatar e voz</h2>
        <p className="max-w-prose text-sm text-fg-muted">
          Cria o avatar de {name} a partir da foto e clona a voz a partir da amostra. Primeiro o orçamento; nada é enviado nem cobrado antes de você aprovar.
        </p>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Pronome" htmlFor={id('pronoun')}>
          <Select
            id={id('pronoun')}
            value={pronoun}
            onChange={(e) => {
              const p = e.target.value as Pronoun;
              setPronoun(p);
              if (!roleTouched) setRole(ROLE_DEFAULT[p]);
            }}
          >
            {(Object.keys(PRONOUN_LABEL) as Pronoun[]).map((p) => (
              <option key={p} value={p}>{PRONOUN_LABEL[p]}</option>
            ))}
          </Select>
        </Field>
        <Field label="Papel no letreiro" htmlFor={id('role')} required>
          <Input id={id('role')} value={role} onChange={(e) => { setRole(e.target.value); setRoleTouched(true); }} maxLength={60} />
        </Field>
        <Field label="Estúdio" htmlFor={id('studio')} hint="As três câmeras (esquerda, direita e 3/4) são geradas dentro dele." required>
          <Select id={id('studio')} value={studioKey} onChange={(e) => setStudioKey(e.target.value)} aria-describedby={fieldHintId(id('studio'))}>
            {studios.map((s) => (
              <option key={s.key} value={s.key}>{s.name}</option>
            ))}
          </Select>
        </Field>
        {studio?.previewUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={studio.previewUrl} alt={`Cenário: ${studio.name}`} className="aspect-video w-full rounded-xl border border-line object-cover" loading="lazy" />
        )}
      </div>
      <label className="flex min-h-11 max-w-prose cursor-pointer items-start gap-3 text-sm">
        <Checkbox checked={styling} onChange={(e) => setStyling(e.target.checked)} className="mt-0.5" data-testid="presenter-styling-enable" />
        <span>
          Parar depois do avatar para a produção do visual
          <span className="block text-xs text-fg-muted">Roupa, cabelo, barba, maquiagem e luz, aprovados pela pessoa antes das câmeras. Cada opção de visual é paga e orçada à parte; dá para seguir sem.</span>
        </span>
      </label>

      {(!quote || stale) && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="paid" onClick={() => void calculate()} disabled={!ready || busy !== null} data-testid="presenter-generation-quote">
            {busy === 'quote' ? 'Calculando…' : stale ? 'Calcular de novo' : 'Calcular orçamento'}
          </Button>
          {!ready && <p className="text-sm text-fg-muted">Preencha o papel no letreiro e escolha o estúdio.</p>}
        </div>
      )}

      {quote && !stale && (
        <div className="space-y-4 rounded-xl border border-paid/50 bg-paid-soft p-4 text-sm text-fg" role="region" aria-labelledby="pg-quote-title" data-testid="presenter-generation-quote-box">
          <p id="pg-quote-title" className="font-display text-base font-semibold text-paid">
            {quote.simulated ? 'Orçamento (modo de demonstração: nada sai do servidor e nada será cobrado)' : 'Orçamento: esta ação é paga e envia dados da pessoa a fornecedores'}
          </p>
          <div className="grid gap-4 sm:grid-cols-[7rem_minmax(0,1fr)]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={quote.sends.photoUrl} alt={`Foto de ${quote.name} que vai ao HeyGen (${POSE_PT[quote.sends.photoPose] ?? quote.sends.photoPose})`} className="aspect-[3/4] w-28 rounded-lg border border-line object-cover" />
            <ul className="space-y-1.5">
              <li>
                <strong>O que sai da plataforma:</strong> esta foto {POSE_PT[quote.sends.photoPose] ?? ''} vai ao HeyGen e {quote.sends.voiceTakes === 1 ? `a gravação de voz (${clock(quote.sends.voiceSeconds)}) vai` : `as ${quote.sends.voiceTakes} gravações de voz (${clock(quote.sends.voiceSeconds)} somados) vão`} ao ElevenLabs. As outras {quote.sends.photosKept} fotos ficam só aqui.
              </li>
              <li>
                <strong>O que é criado:</strong> {quote.looks} visuais no HeyGen (o avatar e as câmeras {quote.cameras.map((c) => ZONE_LABEL[c.zone]?.toLowerCase() ?? c.name).join(', ').replace(/, ([^,]*)$/, ' e $1')} no {quote.studio}) e uma voz clonada no ElevenLabs.
              </li>
              <li>
                <strong>Custo estimado:</strong> {quote.simulated ? usd(0) : `≈ ${quote.estimate.heygenCredits} créditos de API do HeyGen (${usd(quote.estimate.usd)})`}. {quote.estimate.note}
              </li>
              {styling && (
                <li>
                  <strong>Produção do visual:</strong> a geração para depois do avatar; cada opção de visual custa ≈ 1 crédito{quote.simulated ? '' : ` (${usd(quote.estimate.stylingPerOption.usd)})`} e é aprovada à parte.
                </li>
              )}
              {quote.budget && quote.budget.limitUsd !== null && (
                <li className={cn(quote.budget.exceeded && 'font-medium text-danger')}>
                  <strong>Teto de 24 h:</strong> {usd(quote.budget.spentUsd)} já comprometidos de {usd(quote.budget.limitUsd)}.{quote.budget.exceeded ? ' Este pedido passaria do teto; a aprovação será recusada.' : ''}
                </li>
              )}
              <li>
                <strong>Autorização:</strong> {quote.consent.name}, em {day(quote.consent.at)}
                {quote.consent.mode === 'on_behalf' ? ' (registro feito em nome da pessoa)' : ''}, termo {quote.consent.termVersion}, que prevê o envio a fornecedores.
              </li>
              <li>
                Entra na biblioteca como <span className="font-mono text-xs">{quote.presenterKey}</span> e o kit <span className="font-mono text-xs">{quote.kitKey}</span>
                {quote.copiesFrom ? `, com marca, direção, regras e alunos de teste de "${quote.copiesFrom.name}"` : ''}. Vídeos com este apresentador levam o aviso de apresentador gerado por IA.
              </li>
            </ul>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="paid" className="bg-paid font-semibold text-accent-fg hover:bg-paid hover:brightness-110" onClick={() => void approve()} disabled={busy !== null || !!quote.budget?.exceeded} data-testid="presenter-generation-approve">
              {busy === 'approve' ? 'Enviando…' : 'Aprovar e gerar'}
            </Button>
            <Button variant="ghost" onClick={() => setQuote(null)} disabled={busy === 'approve'}>Voltar</Button>
          </div>
        </div>
      )}
      <div aria-live="polite">{error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}</div>
    </section>
  );
}

/** Andamento da geração aprovada (consulta a cada 5 s enquanto a página está aberta). */
function GenerationProgress({ captureId, consentName, catalog, status: s, onStatus, autoStart }: { captureId: string; consentName: string; catalog: StylingCatalog; status: GenerationStatusView; onStatus: (s: GenerationStatusView) => void; autoStart: boolean }) {
  const router = useRouter();
  const [running, setRunning] = React.useState(autoStart || !!initialBusy(s));
  const [restyleOpen, setRestyleOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const endpoint = `/api/library/presenter-captures/${captureId}/generation`;

  const step = React.useCallback(
    async (retryFailed = false) => {
      setBusy(true);
      try {
        const r = await api<{ status: GenerationStatusView }>(endpoint, { json: { action: 'advance', retryFailed } });
        onStatus(r.status);
        setError(null);
        if (!keepsPolling(r.status)) {
          setRunning(false);
          router.refresh();
        }
      } catch (e) {
        setError(errText(e, 'Não foi possível consultar a geração.'));
        setRunning(false);
      }
      setBusy(false);
    },
    [endpoint, onStatus, router],
  );

  React.useEffect(() => {
    if (!running) return;
    let alive = true;
    let t: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await step();
      if (alive) t = setTimeout(tick, 5000);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [running, step]);

  async function removeGenerated() {
    setBusy(true);
    setError(null);
    try {
      await api(endpoint, { method: 'DELETE' });
      setConfirmDelete(false);
      onStatus({ captureId, name: s.name, status: 'awaiting_generation', step: 'idle', simulated: false, notes: [], cameras: [], voice: { status: 'waiting' } });
      router.refresh();
    } catch (e) {
      setError(errText(e, 'Não foi possível apagar o avatar e a voz. Nada foi apagado aqui.'));
    }
    setBusy(false);
  }

  const restyleView = s.styling?.mode === 'restyle';
  // troca de visual terminada (ou desfeita): o painel fecha
  const wasRestyle = React.useRef(restyleView);
  React.useEffect(() => {
    if (wasRestyle.current && !restyleView) setRestyleOpen(false);
    wasRestyle.current = restyleView;
  }, [restyleView]);
  const showStyling = (s.step === 'styling' && s.status === 'generating') || restyleView || (restyleOpen && s.status === 'ready');
  const center = s.cameras.find((c) => c.zone === 'center' && c.previewUrl);
  const stylingPanel = showStyling ? (
    <PresenterStyling
      captureId={captureId}
      name={s.name}
      consentName={consentName}
      catalog={catalog}
      mode={s.status === 'ready' ? 'restyle' : 'initial'}
      {...(s.styling ? { view: s.styling } : {})}
      {...((s.status === 'ready' ? center?.previewUrl : s.base?.previewUrl) ? { beforeUrl: (s.status === 'ready' ? center?.previewUrl : s.base?.previewUrl)! } : {})}
      onStatus={(x) => onStatus(x as GenerationStatusView)}
      onRun={(retryFailed) => {
        if (retryFailed) void step(true).then(() => setRunning(true));
        else setRunning(true);
      }}
      onClose={() => setRestyleOpen(false)}
    />
  ) : null;

  const chosenLook = s.styling?.chosenId ? s.styling.looks.find((l) => l.id === s.styling!.chosenId) : undefined;
  const baseStatus = s.base?.status ?? (s.step === 'character' ? 'generating' : 'waiting');
  const rows = [
    { id: 'base', label: 'Avatar pela foto', status: baseStatus, previewUrl: s.base?.previewUrl, done: 'pronto' },
    ...(chosenLook ? [{ id: 'visual', label: 'Visual escolhido', status: 'ready', previewUrl: chosenLook.previewUrl, done: 'aprovado' }] : []),
    ...s.cameras.map((c) => ({ id: c.id, label: `Câmera ${ZONE_LABEL[c.zone ?? ''] ?? c.name}`, status: c.status, previewUrl: c.previewUrl, done: 'pronta' })),
    { id: 'voice', label: 'Voz clonada', status: s.voice.status === 'ready' ? 'ready' : s.step === 'voice' && running ? 'generating' : 'waiting', previewUrl: undefined, done: 'pronta' },
  ];
  const text = (r: (typeof rows)[number]) => (r.status === 'ready' ? r.done : STATUS_PT[r.status] ?? r.status);
  return (
    <>
    <section className="panel space-y-4 p-5 sm:p-6" aria-label={`Geração de ${s.name}`} data-testid="presenter-generation-progress">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-lg font-semibold">
          {s.status === 'ready'
            ? `O avatar e a voz de ${s.name} estão prontos`
            : s.status === 'failed'
              ? `A geração de ${s.name} parou`
              : s.step === 'styling'
                ? `O avatar de ${s.name} está pronto: falta a produção do visual`
                : `Gerando o avatar e a voz de ${s.name}`}
        </h2>
        {s.simulated && <span className="text-xs text-fg-faint">modo de demonstração: as prévias não são da pessoa</span>}
      </div>
      <ol className={cn('grid grid-cols-2 gap-3', chosenLook ? 'sm:grid-cols-3 lg:grid-cols-6' : 'max-w-4xl sm:grid-cols-5')}>
        {rows.map((r) => (
          <li key={r.id} className="space-y-2">
            {r.previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={r.previewUrl} alt={r.label} className="aspect-video w-full rounded-lg border border-line object-cover" loading="lazy" />
            ) : (
              <div className={cn('grid aspect-video w-full place-items-center rounded-lg border border-dashed text-xs', r.status === 'failed' ? 'border-danger/50 text-danger' : r.status === 'ready' ? 'border-success/50 text-success' : 'border-line text-fg-faint')}>{text(r)}</div>
            )}
            <p className="text-sm">
              {r.label} <span className={cn('text-xs', r.status === 'ready' ? 'text-success' : r.status === 'failed' ? 'text-danger' : 'text-fg-muted')}>({text(r)})</span>
            </p>
          </li>
        ))}
      </ol>
      <div aria-live="polite" className="space-y-2 text-sm">
        {s.status === 'ready' && (
          <p className="rounded-lg bg-success-soft px-3 py-2">
            Pronto: o kit <span className="font-mono text-xs">{s.kitKey}</span> está na biblioteca, em Kits prontos. Vídeos com este apresentador levam o aviso de apresentador gerado por IA.
          </p>
        )}
        {s.voice.requiresVerification && <p className="rounded-lg bg-paid-soft px-3 py-2">O ElevenLabs pede a verificação desta voz na conta antes de ela poder narrar.</p>}
        {s.error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-danger">{s.error}</p>}
        {error && <p className="rounded-lg bg-danger-soft px-3 py-2 text-danger">{error}</p>}
        {!!s.notes.length && (
          <ul className="list-disc pl-5 text-xs text-fg-muted">
            {s.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {s.status === 'ready' && <Link href={sectionPath('kit')} className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }))}>Ver os kits</Link>}
        {s.status === 'ready' && !showStyling && (
          <Button variant="secondary" size="sm" onClick={() => setRestyleOpen(true)} data-testid="presenter-styling-open">
            Mudar o visual
          </Button>
        )}
        {s.status === 'failed' && !running && (
          <Button variant="paid" size="sm" disabled={busy} onClick={() => void step(true).then(() => setRunning(true))} data-testid="presenter-generation-retry">
            Pedir de novo o que falhou
          </Button>
        )}
        {s.status === 'generating' && s.step !== 'styling' && !running && (
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => setRunning(true)} data-testid="presenter-generation-resume">
            Continuar a geração
          </Button>
        )}
        {!running && !confirmDelete && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmDelete(true)} data-testid="presenter-generation-delete">
            Apagar avatar e voz
          </Button>
        )}
        {s.status !== 'ready' && s.step !== 'styling' && !running && <p className="text-xs text-fg-faint">{s.status === 'failed' ? 'Pede de novo só o que falhou; essa nova tentativa pode ser cobrada.' : 'Já aprovado; continuar não paga de novo.'}</p>}
      </div>
      {confirmDelete && (
        <div className="space-y-3 rounded-xl border border-line p-4" role="group" aria-label="Confirmar exclusão do avatar e da voz">
          <p className="text-sm">
            Apagar o avatar e a voz de <strong>{s.name}</strong>{s.simulated ? '' : ' no HeyGen e no ElevenLabs'} e tirar o instrutor e o kit da biblioteca? As fotos, a amostra de voz e a autorização continuam guardadas. Vídeos já prontos não mudam, mas não dá mais para gerar vídeo novo com este avatar.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="danger" disabled={busy} onClick={() => void removeGenerated()} data-testid="presenter-generation-delete-confirm">
              {busy ? 'Apagando…' : 'Sim, apagar avatar e voz'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancelar</Button>
          </div>
        </div>
      )}
    </section>
    {stylingPanel}
    </>
  );
}

/** Ao abrir a página com opções ou câmeras do visual gerando, a consulta recomeça sozinha. */
function initialBusy(s: GenerationStatusView): boolean {
  return !!s.styling?.busy;
}
