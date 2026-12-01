'use client';

import * as React from 'react';
import Link from 'next/link';
import { Headphones, Sparkles } from 'lucide-react';
import {
  PODCAST_FREE_TEXT_MAX,
  PODCAST_LENGTHS,
  PODCAST_LENGTH_KEYS,
  PODCAST_QUESTION_MAX,
  podcastAudioState,
  podcastScriptState,
  type CourseDocument,
  type CoursePodcast,
  type PodcastLength,
  type PodcastScript,
} from '@lms/course-schema';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button, buttonVariants } from '@/components/ui/button';
import { Badge } from '@/components/ui/card';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/input';
import { useDraft } from '@/components/studio/draft-provider';
import { lessonStats } from './wizard-state';
import { RUN_ACTIVE, cancelRun, errorMessage, formatElapsed, isStalled, useAiCapabilities, useApplyProposals, useElapsedSeconds, type AgentProposal, type AgentRun } from './agent-api';

const POLL_MS = 2500;

interface PodcastProposalPayload {
  script: PodcastScript;
}
interface PodcastProposalSummary {
  lines?: number;
  chars?: number;
  newExamples?: number;
  warnings?: number;
  repairs?: number;
}

/** Voz da biblioteca (modelo `voice`), como a rota /api/library devolve. */
interface LibraryVoice {
  id: string;
  key: string;
  name: string;
  data: { provider: 'elevenlabs' | 'heygen'; voiceId: string; voiceName?: string; pronoun?: 'she' | 'he' | 'they' };
}

export const SCRIPT_STATE_LABEL = { none: 'Sem roteiro', pending: 'Roteiro a aprovar', approved: 'Roteiro aprovado' } as const;
export const AUDIO_STATE_LABEL = { none: 'Sem áudio', current: 'Áudio gravado', stale: 'Áudio desatualizado' } as const;

function setPodcast(doc: CourseDocument, fn: (p: CoursePodcast) => CoursePodcast): CourseDocument {
  const current: CoursePodcast = doc.extras?.podcast ?? { options: { enabled: false, length: 'curto' } };
  return { ...doc, extras: { ...(doc.extras ?? {}), podcast: fn(current) } };
}

/** Segunda voz sugerida: uma voz do ElevenLabs da biblioteca, de gênero diferente da voz do curso. */
export function suggestSecondVoice(voices: readonly LibraryVoice[], doc: Pick<CourseDocument, 'presentation'>): LibraryVoice | undefined {
  const own = doc.presentation.voiceId;
  const pronoun = doc.presentation.presenterPronoun;
  const options = voices.filter((v) => v.data.provider === 'elevenlabs' && v.data.voiceId !== own);
  return options.find((v) => v.data.pronoun && v.data.pronoun !== pronoun && v.data.pronoun !== 'they') ?? options[0];
}

/**
 * "Podcast do curso" no bloco de extras do passo Publicar: desligado por padrão (nada é gerado, cobrado ou
 * mostrado). Ligado, o autor escolhe a duração, a segunda voz, a pergunta do episódio (opcional; em branco, a IA
 * escolhe) e os dois campos livres, pede o roteiro à IA (tarefa
 * `podcast_script`) e leva a proposta para a revisão, que fica na página própria do podcast (revisar, aprovar,
 * orçar e gravar).
 */
export function PodcastBlock() {
  const { courseId, document: doc, update, saveNow } = useDraft();
  const ai = useAiCapabilities();
  const { applyOne, reject } = useApplyProposals();
  const podcast = doc.extras?.podcast;
  const options = podcast?.options ?? { enabled: false, length: 'curto' as PodcastLength };
  const [voices, setVoices] = React.useState<LibraryVoice[] | null>(null);
  const [run, setRun] = React.useState<AgentRun | null>(null);
  const [proposal, setProposal] = React.useState<AgentProposal<PodcastProposalPayload, PodcastProposalSummary> | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<'start' | 'apply' | 'reject' | 'cancel' | null>(null);

  const active = !!run && RUN_ACTIVE.has(run.status);
  const elapsed = useElapsedSeconds(run?.createdAt, active);
  const stalled = isStalled(run, elapsed);
  const lessonsWithScenes = doc.modules.flatMap((m) => m.lessons).filter((l) => !lessonStats(l).empty).length;
  const courseVoiceOk = doc.presentation.voiceProvider === 'elevenlabs' && !!doc.presentation.voiceId && !/^sim_/i.test(doc.presentation.voiceId);
  const elevenVoices = React.useMemo(() => (voices ?? []).filter((v) => v.data.provider === 'elevenlabs' && v.data.voiceId !== doc.presentation.voiceId), [voices, doc.presentation.voiceId]);
  const scriptState = podcastScriptState(podcast);
  const audioState = podcastAudioState(podcast);

  const patchOptions = (patch: Partial<CoursePodcast['options']>, coalesce?: string) =>
    update((d) => setPodcast(d, (p) => ({ ...p, options: { ...p.options, ...patch } })), coalesce ? { coalesce } : undefined);

  // vozes da biblioteca (só leitura)
  React.useEffect(() => {
    if (!options.enabled || voices) return;
    let alive = true;
    api<{ templates: LibraryVoice[] }>('/api/library?kind=voice')
      .then((r) => alive && setVoices(r.templates))
      .catch(() => alive && setVoices([]));
    return () => {
      alive = false;
    };
  }, [options.enabled, voices]);

  // ligado e sem segunda voz: grava a sugerida (uma vez, quando a lista chega)
  React.useEffect(() => {
    if (!options.enabled || options.secondVoice || !voices) return;
    const s = suggestSecondVoice(voices, doc);
    if (s) patchOptions({ secondVoice: { voiceId: s.data.voiceId, voiceName: s.data.voiceName || s.name } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.enabled, options.secondVoice, voices]);

  // último pedido de roteiro (em andamento ou com proposta pendente)
  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await api<{ runs: AgentRun[] }>(`/api/courses/${courseId}/agent/runs`);
        const last = r.runs.find((x) => x.task === 'podcast_script');
        if (!last) return;
        let p: AgentProposal<PodcastProposalPayload, PodcastProposalSummary> | null = null;
        if (last.status === 'succeeded' && last.proposalId) {
          const got = (await api<{ proposal: AgentProposal<PodcastProposalPayload, PodcastProposalSummary> }>(`/api/agent-proposals/${last.proposalId}`)).proposal;
          if (got.status === 'proposed' || got.status === 'conflict') p = got;
        }
        if (!alive) return;
        if (p) setProposal(p);
        if (RUN_ACTIVE.has(last.status) || p || last.status === 'failed') setRun(last);
      } catch {
        /* sem histórico */
      }
    })();
    return () => {
      alive = false;
    };
  }, [courseId]);

  // acompanha o pedido até terminar
  React.useEffect(() => {
    if (!run || !RUN_ACTIVE.has(run.status)) return;
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const r = await api<{ run: AgentRun }>(`/api/agent-runs/${run.id}`);
        let p: AgentProposal<PodcastProposalPayload, PodcastProposalSummary> | null = null;
        if (r.run.status === 'succeeded' && r.run.proposalId) p = (await api<{ proposal: AgentProposal<PodcastProposalPayload, PodcastProposalSummary> }>(`/api/agent-proposals/${r.run.proposalId}`)).proposal;
        if (!alive) return;
        if (p) setProposal(p);
        setRun(r.run);
      } catch (e) {
        if (alive) setError(errorMessage(e, 'Perdemos o contato com a geração. Tente de novo.'));
      }
    }, POLL_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [run]);

  const start = async () => {
    setBusy('start');
    setError(null);
    try {
      await saveNow();
      const r = await api<{ run: { id: string; status: 'queued' } }>(`/api/courses/${courseId}/agent/podcast-script`, { json: {} });
      setRun({ id: r.run.id, task: 'podcast_script', status: 'queued', provider: ai.caps?.provider ?? '', model: ai.caps?.model ?? '', createdAt: new Date().toISOString() });
      setProposal(null);
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível pedir o roteiro'));
    } finally {
      setBusy(null);
    }
  };

  const cancel = async () => {
    if (!run) return;
    setBusy('cancel');
    try {
      setRun(await cancelRun(run.id));
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível cancelar'));
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!proposal) return;
    setBusy('apply');
    setError(null);
    try {
      await applyOne(proposal.id, { force: true });
      setProposal(null);
      setRun(null);
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível levar o roteiro para a revisão'));
    } finally {
      setBusy(null);
    }
  };

  const discard = async () => {
    if (!proposal) return;
    setBusy('reject');
    try {
      await reject(proposal.id);
    } catch {
      /* descarta localmente mesmo assim */
    } finally {
      setProposal(null);
      setRun(null);
      setBusy(null);
    }
  };

  const reviewHref = `/estudio/cursos/${courseId}/podcast`;
  const canGenerate = ai.configured && courseVoiceOk && lessonsWithScenes > 0 && !!options.secondVoice;

  return (
    <section aria-labelledby="podcast-title" className="space-y-4" data-testid="review-podcast">
      <div className="flex items-center gap-2.5">
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-ai-soft text-ai"><Headphones className="h-5 w-5" aria-hidden="true" /></span>
        <div>
          <h3 id="podcast-title" className="font-display text-lg font-bold">Podcast do curso</h3>
          <p className="text-sm text-fg-muted">Uma conversa de duas vozes em torno de uma pergunta do público, respondida com o que o curso ensina, para o aluno ouvir quando quiser. A voz do curso conduz; a segunda voz opina, duvida e traz o lado prático.</p>
        </div>
      </div>

      <div className="space-y-5 rounded-xl border border-line bg-bg-2 p-5">
        <label className="flex min-h-11 cursor-pointer items-start gap-3">
          <Checkbox role="switch" aria-checked={options.enabled} checked={options.enabled} onChange={(e) => patchOptions({ enabled: e.target.checked })} className="mt-0.5" data-testid="podcast-enabled" />
          <span className="text-sm">
            <span className="block font-medium text-fg">Fazer o podcast deste curso</span>
            <span className="block text-fg-muted">{options.enabled ? 'Ligado. Nada é gravado sem o roteiro revisado e aprovado e sem o orçamento aprovado.' : 'Desligado: nada é gerado, nada é cobrado e o aluno não vê nada.'}</span>
          </span>
        </label>

        {options.enabled && (
          <>
            {!courseVoiceOk && (
              <p role="alert" className="rounded-lg border border-paid/30 bg-paid-soft px-3 py-2 text-sm text-paid" data-testid="podcast-voice-missing">
                A voz que conduz o podcast é a voz do curso, e ela precisa ser do ElevenLabs. Escolha uma voz do ElevenLabs no passo{' '}
                <Link href={`/estudio/cursos/${courseId}/montar?passo=apresentacao`} className="font-medium underline">Apresentação</Link> antes de gerar.
              </p>
            )}

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-fg">Duração</legend>
              <div className="flex flex-wrap gap-2">
                {PODCAST_LENGTH_KEYS.map((k) => (
                  <label key={k} className={cn('flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3.5 text-sm', options.length === k ? 'border-accent-strong bg-surface' : 'border-line')}>
                    <input type="radio" name="podcast-length" value={k} checked={options.length === k} onChange={() => patchOptions({ length: k })} />
                    <span><span className="font-medium">{PODCAST_LENGTHS[k].label}</span> <span className="text-fg-muted">({PODCAST_LENGTHS[k].minutes})</span></span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Voz que conduz" htmlFor="podcast-voice-a" hint="É sempre a voz do curso (passo Apresentação).">
                <p id="podcast-voice-a" className="flex min-h-11 items-center rounded-xl border border-line bg-surface px-3 text-sm text-fg">{doc.presentation.voiceName || doc.presentation.voiceId || 'Sem voz escolhida'}</p>
              </Field>
              <Field label="Segunda voz" htmlFor="podcast-voice-b" hint={elevenVoices.length ? 'Vozes do ElevenLabs da biblioteca. A sugerida é de gênero diferente da voz do curso.' : voices ? 'Nenhuma voz do ElevenLabs na biblioteca. Cadastre uma em Biblioteca > Vozes.' : 'Carregando as vozes da biblioteca…'}>
                <Select
                  id="podcast-voice-b"
                  value={options.secondVoice?.voiceId ?? ''}
                  onChange={(e) => {
                    const v = elevenVoices.find((x) => x.data.voiceId === e.target.value);
                    patchOptions({ secondVoice: v ? { voiceId: v.data.voiceId, voiceName: v.data.voiceName || v.name } : undefined });
                  }}
                  data-testid="podcast-second-voice"
                >
                  <option value="">Escolha a segunda voz</option>
                  {options.secondVoice && !elevenVoices.some((v) => v.data.voiceId === options.secondVoice!.voiceId) && <option value={options.secondVoice.voiceId}>{options.secondVoice.voiceName || options.secondVoice.voiceId}</option>}
                  {elevenVoices.map((v) => (
                    <option key={v.id} value={v.data.voiceId}>{v.data.voiceName || v.name}</option>
                  ))}
                </Select>
              </Field>
            </div>

            <Field label="Pergunta do episódio (opcional)" htmlFor="podcast-question" hint="Uma dúvida real do público, do jeito que ele diria. Em branco, a IA escolhe.">
              <Input id="podcast-question" maxLength={PODCAST_QUESTION_MAX} value={options.question ?? ''} placeholder="Ex.: Sem experiência, eu tenho chance?" onChange={(e) => patchOptions({ question: e.target.value || undefined }, 'podcast.question')} data-testid="podcast-question" />
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Contextos que quero nos exemplos (opcional)" htmlFor="podcast-contexts" hint="Ex.: comércio de bairro, primeiro estágio, transporte público.">
                <Textarea id="podcast-contexts" rows={3} maxLength={PODCAST_FREE_TEXT_MAX} value={options.exampleContexts ?? ''} onChange={(e) => patchOptions({ exampleContexts: e.target.value || undefined }, 'podcast.contexts')} />
              </Field>
              <Field label="O que evitar (opcional)" htmlFor="podcast-avoid" hint="Ex.: futebol, gírias regionais, citar marcas.">
                <Textarea id="podcast-avoid" rows={3} maxLength={PODCAST_FREE_TEXT_MAX} value={options.avoid ?? ''} onChange={(e) => patchOptions({ avoid: e.target.value || undefined }, 'podcast.avoid')} />
              </Field>
            </div>

            {error && <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}

            <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="podcast-state">
              <Badge tone={scriptState === 'approved' ? 'success' : scriptState === 'pending' ? 'warning' : 'neutral'}>{SCRIPT_STATE_LABEL[scriptState]}</Badge>
              <Badge tone={audioState === 'current' ? 'success' : audioState === 'stale' ? 'warning' : 'neutral'}>{AUDIO_STATE_LABEL[audioState]}{podcast?.audio?.simulated ? ' (simulado)' : ''}</Badge>
              {audioState === 'stale' && <span className="text-fg-muted">O roteiro mudou depois da gravação: o áudio antigo não vai para o aluno até regravar.</span>}
            </div>

            {proposal ? (
              <div className="space-y-3 rounded-xl border border-ai/30 bg-surface p-4" data-testid="podcast-proposal">
                <p className="text-sm text-fg">
                  <span className="font-semibold">Roteiro novo pronto:</span> {proposal.summary.lines ?? 0} falas, {proposal.summary.chars ?? 0} caracteres, {proposal.summary.newExamples ?? 0} {proposal.summary.newExamples === 1 ? 'exemplo novo' : 'exemplos novos'}
                  {proposal.summary.warnings ? `, ${proposal.summary.warnings} ${proposal.summary.warnings === 1 ? 'aviso' : 'avisos'} para a revisão` : ', sem avisos'}.
                  {scriptState !== 'none' && ' Levar para a revisão substitui o roteiro atual (e o aprovado precisa ser aprovado de novo).'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => void apply()} disabled={busy !== null} data-testid="podcast-apply">{busy === 'apply' ? 'Levando…' : 'Levar para a revisão'}</Button>
                  <Button variant="ghost" onClick={() => void discard()} disabled={busy !== null}>Descartar</Button>
                </div>
              </div>
            ) : active ? (
              <div className="space-y-2" role="status" aria-live="polite" data-testid="podcast-running">
                <p className="text-sm text-fg">{run?.status === 'queued' ? 'Na fila' : 'Escrevendo, conferindo e ajustando o roteiro'} · {formatElapsed(elapsed)}</p>
                {stalled && <p className="text-sm text-paid">O pedido está na fila há mais de 2 minutos. O worker pode estar parado.</p>}
                <Button variant="ghost" size="sm" onClick={() => void cancel()} disabled={busy !== null}>Cancelar</Button>
              </div>
            ) : (
              <div className="space-y-2">
                {run?.status === 'failed' && run.error ? <p className="text-sm text-danger">O último pedido falhou: {run.error}</p> : null}
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="ai" onClick={() => void start()} disabled={busy !== null || !canGenerate} data-testid="podcast-generate">
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                    {busy === 'start' ? 'Pedindo…' : scriptState === 'none' ? 'Gerar roteiro do podcast' : 'Gerar outro roteiro'}
                  </Button>
                  <p className="text-xs text-fg-muted">
                    {lessonsWithScenes === 0 ? 'Escreva as aulas antes.' : !options.secondVoice ? 'Escolha a segunda voz antes.' : ai.caps?.provider === 'fake' ? 'Modo de demonstração: roteiro-modelo com a pergunta e frases de até quatro aulas.' : 'Usa só a IA de texto (centavos de dólar). A gravação é paga à parte, com orçamento.'}
                  </p>
                </div>
              </div>
            )}

            {scriptState !== 'none' && (
              <Link href={reviewHref} className={cn(buttonVariants({ variant: scriptState === 'approved' ? 'secondary' : 'primary' }))} data-testid="podcast-open-review">
                {scriptState === 'approved' ? 'Abrir o roteiro e a gravação' : 'Revisar e aprovar o roteiro'}
              </Link>
            )}
          </>
        )}
      </div>
    </section>
  );
}
