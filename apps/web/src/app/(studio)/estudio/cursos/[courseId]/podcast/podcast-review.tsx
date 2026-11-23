'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, Check, CircleAlert, Plus, Trash2, Undo2 } from 'lucide-react';
import {
  PODCAST_LENGTHS,
  PODCAST_LINE_MAX_CHARS,
  PODCAST_SCRIPT_QUESTION_MAX,
  PODCAST_LINE_TYPES,
  PODCAST_LINE_TYPE_LABELS,
  estimatePodcastSeconds,
  formatPodcastDuration,
  isPodcastScriptApproved,
  newPodcastLineId,
  podcastAudioState,
  podcastChars,
  podcastScriptState,
  validatePodcastScript,
  type CourseDocument,
  type PodcastLine,
  type PodcastRuleIssue,
  type PodcastScript,
  type PodcastWarning,
} from '@lms/course-schema';
import { api, ApiError } from '@/lib/api';
import { cn, formatDate } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge, Card } from '@/components/ui/card';
import { Field, Input, Select, Textarea } from '@/components/ui/input';
import { SaveStatus, useDraft } from '@/components/studio/draft-provider';
import { errorMessage, useApplyProposals } from '@/components/studio/wizard/agent-api';
import { AUDIO_STATE_LABEL, SCRIPT_STATE_LABEL } from '@/components/studio/wizard/podcast-block';

/** Rótulos da conferência da IA (os tipos do piloto). */
const CHECK_LABELS: Record<string, string> = {
  afirmacao_sem_origem: 'Afirmação sem origem nas aulas',
  fato_novo_no_exemplo: 'Fato novo no exemplo',
  contradiz_a_aula: 'Contradiz a aula',
  exemplo_repetido_do_curso: 'Exemplo repetido do curso',
  aula_errada: 'Aula errada',
  forma: 'Forma',
  tamanho: 'Tamanho',
  fala_longa: 'Fala longa',
  fala_vazia: 'Fala vazia',
  aula_inexistente: 'Aula que não existe',
  ensinamento_sem_aula: 'Sem aula de origem',
  bloco_sem_exemplo: 'Bloco sem exemplo novo',
  palavra_proibida: 'Palavra proibida',
  muitas_aulas: 'Aulas demais',
  pingue_pongue: 'Pingue-pongue',
  recapitulacao: 'Recapitulação',
  sem_pergunta: 'Sem a pergunta do episódio',
};

interface PublicJob {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';
  phase: string;
  scriptHash: string;
  simulated: boolean;
  totalChars: number;
  chargedChars: number;
  costEstimatedUsd: number | null;
  creditsEstimated: number | null;
  costActualUsd: number | null;
  creditsActual: number | null;
  parts: { total: number; recorded: number; reused: number };
  durationSeconds: number | null;
  lastError: string | null;
  resumable: boolean;
  approvedAt: string;
  createdAt: string;
}
interface Quote {
  scriptHash: string;
  mode: 'demo' | 'real';
  simulated: boolean;
  parts: number;
  reusedParts: number;
  totalChars: number;
  chargedChars: number;
  estimatedUsd: number;
  estimatedCredits: number;
  estimatedSeconds: number;
  voices: { A: string; B: string };
  ruleIssues: number;
  budget: { limitUsd: number | null; spentUsd: number; addUsd: number; remainingUsd: number | null; exceeded: boolean } | null;
}

const usd = (v: number) => `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const OPEN = new Set(['queued', 'running']);
const PHASE_LABEL: Record<string, string> = { waiting: 'Na fila', recording: 'Gravando as partes', joining: 'Emendando e nivelando o volume', attaching: 'Guardando o áudio', done: 'Pronto', failed: 'Falhou', canceled: 'Cancelado' };

function setScript(doc: CourseDocument, fn: (s: PodcastScript) => PodcastScript): CourseDocument {
  const p = doc.extras?.podcast;
  if (!p?.script) return doc;
  return { ...doc, extras: { ...doc.extras, podcast: { ...p, script: fn(p.script) } } };
}

export function PodcastReview({ courseId, canEdit }: { courseId: string; canEdit: boolean }) {
  const { document: doc, update, undo, canUndo } = useDraft();
  const { withRevision } = useApplyProposals();
  const podcast = doc.extras?.podcast;
  const script = podcast?.script;
  const lines = script?.lines ?? [];
  const length = podcast?.options.length ?? 'curto';
  const range = PODCAST_LENGTHS[length];
  const chars = podcastChars(lines);
  const lessons = React.useMemo(() => doc.modules.flatMap((m) => m.lessons.map((l) => ({ id: l.id, title: l.title, module: m.title }))), [doc.modules]);
  const rules = React.useMemo(() => (script ? validatePodcastScript(script, { lessonIds: lessons.map((l) => l.id), length }) : []), [script, lessons, length]);
  const conference = (script?.warnings ?? []).filter((w) => w.origem === 'conferencia');
  const scriptState = podcastScriptState(podcast);
  const audioState = podcastAudioState(podcast);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<'approve' | 'quote' | 'record' | 'cancel' | 'resume' | null>(null);
  const [quote, setQuote] = React.useState<Quote | null>(null);
  const [jobs, setJobs] = React.useState<PublicJob[] | null>(null);
  const [mode, setMode] = React.useState<'demo' | 'real' | null>(null);
  const [kept, setKept] = React.useState<Set<string>>(new Set());
  const textRefs = React.useRef(new Map<string, HTMLTextAreaElement>());

  const job = jobs?.[0] ?? null;
  const jobOpen = !!job && OPEN.has(job.status);

  const patchLine = (id: string, patch: Partial<PodcastLine>, field: string) =>
    update((d) => setScript(d, (s) => ({ ...s, lines: s.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)) })), { coalesce: `podcast.${id}.${field}` });
  // a pergunta não entra na impressão: editá-la não desaprova o roteiro nem desatualiza o áudio
  const patchQuestion = (pergunta: string) => update((d) => setScript(d, (s) => ({ ...s, pergunta: pergunta || undefined })), { coalesce: 'podcast.pergunta' });
  const removeLine = (id: string) => update((d) => setScript(d, (s) => ({ ...s, lines: s.lines.filter((l) => l.id !== id), warnings: s.warnings.filter((w) => w.falaId !== id) })));
  const moveLine = (id: string, delta: -1 | 1) =>
    update((d) =>
      setScript(d, (s) => {
        const i = s.lines.findIndex((l) => l.id === id);
        const j = i + delta;
        if (i < 0 || j < 0 || j >= s.lines.length) return s;
        const next = [...s.lines];
        [next[i], next[j]] = [next[j]!, next[i]!];
        return { ...s, lines: next };
      }),
    );
  const insertAfter = (id: string) =>
    update((d) =>
      setScript(d, (s) => {
        const i = s.lines.findIndex((l) => l.id === id);
        const prev = s.lines[i];
        const line: PodcastLine = { id: newPodcastLineId(s.lines), quem: prev?.quem === 'A' ? 'B' : 'A', tipo: 'conversa', aulaId: null, texto: '' };
        const next = [...s.lines];
        next.splice(i + 1, 0, line);
        return { ...s, lines: next };
      }),
    );

  const loadJobs = React.useCallback(async () => {
    try {
      const r = await api<{ mode: 'demo' | 'real'; jobs: PublicJob[] }>(`/api/courses/${courseId}/podcast`);
      setJobs(r.jobs);
      setMode(r.mode);
    } catch {
      setJobs([]);
    }
  }, [courseId]);

  React.useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  // acompanha a gravação aberta; quando termina, traz o áudio novo do rascunho (grava antes o que estiver pendente)
  const { reload, saveNow } = useDraft();
  const wasOpen = React.useRef(false);
  React.useEffect(() => {
    if (wasOpen.current && job?.status === 'succeeded') void saveNow().then(() => reload()).catch(() => undefined);
    wasOpen.current = jobOpen;
  }, [job?.status, jobOpen, reload, saveNow]);
  React.useEffect(() => {
    if (!jobOpen) return;
    const t = setTimeout(() => void loadJobs(), 3000);
    return () => clearTimeout(t);
  }, [jobOpen, job, loadJobs]);

  // o orçamento vale para o roteiro do momento: editar ou aprovar de novo o descarta
  const approvedHash = script?.approval?.hash;
  React.useEffect(() => {
    if (quote && quote.scriptHash !== approvedHash) setQuote(null);
  }, [approvedHash, quote]);

  const approve = async () => {
    setBusy('approve');
    setError(null);
    try {
      await withRevision((expectedRevision) => api(`/api/courses/${courseId}/podcast/approve`, { json: { expectedRevision } }));
      setQuote(null);
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível aprovar o roteiro'));
    } finally {
      setBusy(null);
    }
  };

  const calcQuote = async () => {
    setBusy('quote');
    setError(null);
    try {
      setQuote(await api<Quote>(`/api/courses/${courseId}/podcast/quote`, { method: 'POST' }));
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível calcular o orçamento'));
    } finally {
      setBusy(null);
    }
  };

  const record = async () => {
    if (!quote) return;
    setBusy('record');
    setError(null);
    try {
      await api(`/api/courses/${courseId}/podcast/record`, { json: { scriptHash: quote.scriptHash, confirmPaid: true } });
      setQuote(null);
      await loadJobs();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CONFLICT') setQuote(null);
      setError(errorMessage(e, 'Não foi possível começar a gravação'));
    } finally {
      setBusy(null);
    }
  };

  const jobAction = async (action: 'cancel' | 'resume') => {
    if (!job) return;
    setBusy(action);
    setError(null);
    try {
      await api(`/api/courses/${courseId}/podcast/jobs/${job.id}/${action}`, { method: 'POST' });
      await loadJobs();
    } catch (e) {
      setError(errorMessage(e, action === 'cancel' ? 'Não foi possível cancelar' : 'Não foi possível retomar'));
    } finally {
      setBusy(null);
    }
  };

  const publishHref = `/estudio/cursos/${courseId}/montar?passo=revisao`;

  if (!podcast?.options.enabled || !script || !lines.length) {
    return (
      <Card className="space-y-3" data-testid="podcast-review-empty">
        <h2 className="text-2xl">Podcast do curso</h2>
        <p className="text-sm text-fg-muted">
          {!podcast?.options.enabled ? 'O podcast está desligado neste curso.' : 'Ainda não há roteiro para revisar.'} Ligue o podcast e gere o roteiro em "Extras do curso", no passo Publicar.
        </p>
        <Link href={publishHref} className="text-sm font-medium text-accent-strong hover:underline">Ir para Extras do curso</Link>
      </Card>
    );
  }

  const issuesFor = (id: string): Array<PodcastWarning | PodcastRuleIssue> => [...conference.filter((w) => w.falaId === id), ...rules.filter((r) => r.falaId === id)];
  const generalIssues = [...conference.filter((w) => !w.falaId), ...rules.filter((r) => !r.falaId)];
  const totalIssues = conference.length + rules.length;
  const emptyLines = lines.filter((l) => !l.texto.trim()).length;
  const approvedAt = script.approval && isPodcastScriptApproved(script) ? script.approval : null;
  const sizeTone = chars > range.maxChars ? 'text-danger' : chars < range.minChars ? 'text-paid' : 'text-success';

  return (
    <div className="space-y-8" data-testid="podcast-review">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SaveStatus />
        <div className="flex items-center gap-2">
          <Link href={publishHref} className="inline-flex min-h-11 items-center text-sm font-medium text-accent-strong hover:underline">Voltar para Extras do curso</Link>
          <Button variant="secondary" size="sm" onClick={undo} disabled={!canUndo} aria-label="Desfazer última alteração">
            <Undo2 className="size-4" aria-hidden="true" /> Desfazer
          </Button>
        </div>
      </div>

      <Card className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-2xl">Roteiro do podcast</h2>
            <p className="mt-1 max-w-2xl text-sm text-fg-muted">
              Uma conversa em torno de uma pergunta do público, respondida com o que o curso ensina. Revise cada fala. Ensinamento só do curso; exemplo pode ser novo, mas sem fato novo. Os exemplos novos estão destacados: mantenha, troque o texto ou remova. Editar uma fala depois de aprovar volta o roteiro para "a aprovar".
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Badge tone={scriptState === 'approved' ? 'success' : 'warning'}>{SCRIPT_STATE_LABEL[scriptState]}</Badge>
            <Badge tone={audioState === 'current' ? 'success' : audioState === 'stale' ? 'warning' : 'neutral'}>{AUDIO_STATE_LABEL[audioState]}</Badge>
          </div>
        </div>
        <Field label="Pergunta do episódio" htmlFor="podcast-question" hint={script.pergunta?.trim() ? 'A dúvida do público que a conversa responde. O aluno vê a pergunta abaixo do título do podcast.' : 'Este roteiro não diz qual é a pergunta. Escreva a dúvida do público que a conversa responde.'}>
          <Input
            id="podcast-question"
            value={script.pergunta ?? ''}
            maxLength={PODCAST_SCRIPT_QUESTION_MAX}
            disabled={!canEdit}
            placeholder="Ex.: Sem experiência, eu tenho chance?"
            onChange={(e) => patchQuestion(e.target.value)}
            data-testid="podcast-question"
          />
        </Field>
        <dl className="grid gap-3 text-sm sm:grid-cols-4" data-testid="podcast-counters">
          <div><dt className="text-fg-muted">Caracteres</dt><dd className={cn('font-semibold', sizeTone)}>{chars.toLocaleString('pt-BR')} <span className="font-normal text-fg-muted">(alvo {range.minChars.toLocaleString('pt-BR')} a {range.maxChars.toLocaleString('pt-BR')})</span></dd></div>
          <div><dt className="text-fg-muted">Duração estimada</dt><dd className="font-semibold">{formatPodcastDuration(estimatePodcastSeconds(chars))}</dd></div>
          <div><dt className="text-fg-muted">Falas</dt><dd className="font-semibold">{lines.length} <span className="font-normal text-fg-muted">({lines.filter((l) => l.tipo === 'exemplo_novo').length} exemplos novos)</span></dd></div>
          <div><dt className="text-fg-muted">Avisos</dt><dd className={cn('font-semibold', totalIssues ? 'text-paid' : 'text-success')}>{totalIssues || 'nenhum'}</dd></div>
        </dl>
        {generalIssues.length > 0 && (
          <ul className="space-y-1 text-sm" aria-label="Avisos do roteiro inteiro">
            {generalIssues.map((w, i) => (
              <li key={i} className="flex items-start gap-2 rounded-lg bg-paid-soft px-3 py-2 text-paid">
                <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span><span className="font-medium">{CHECK_LABELS[w.tipo] ?? w.tipo}:</span> {w.explicacao}</span>
              </li>
            ))}
          </ul>
        )}
        {audioState === 'stale' && <p className="rounded-lg bg-paid-soft px-3 py-2 text-sm text-paid">O roteiro mudou depois da gravação. O áudio antigo não vai para o aluno; aprove o roteiro e grave de novo (partes iguais às já gravadas não são pagas de novo).</p>}
      </Card>

      <ol className="space-y-3" aria-label="Falas do roteiro">
        {lines.map((l, idx) => {
          const issues = issuesFor(l.id);
          const isExample = l.tipo === 'exemplo_novo';
          const len = l.texto.trim().length;
          return (
            <li key={l.id} data-testid="podcast-line">
              <div className={cn('grid gap-3 rounded-xl border bg-surface p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,16rem)]', isExample ? 'border-ai/50 bg-ai-soft/30' : 'border-line', issues.length ? 'ring-1 ring-paid/40' : '')}>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="w-8 text-fg-faint" aria-hidden="true">{idx + 1}</span>
                    <label className="sr-only" htmlFor={`quem-${l.id}`}>Quem fala na fala {idx + 1}</label>
                    <Select id={`quem-${l.id}`} className="w-auto min-w-36" value={l.quem} disabled={!canEdit} onChange={(e) => patchLine(l.id, { quem: e.target.value as 'A' | 'B' }, 'quem')}>
                      <option value="A">Voz 1 (conduz)</option>
                      <option value="B">Voz 2 (contraponto)</option>
                    </Select>
                    <label className="sr-only" htmlFor={`tipo-${l.id}`}>Tipo da fala {idx + 1}</label>
                    <Select id={`tipo-${l.id}`} className="w-auto min-w-36" value={l.tipo} disabled={!canEdit} onChange={(e) => patchLine(l.id, { tipo: e.target.value as PodcastLine['tipo'] }, 'tipo')}>
                      {PODCAST_LINE_TYPES.map((t) => <option key={t} value={t}>{PODCAST_LINE_TYPE_LABELS[t]}</option>)}
                    </Select>
                    <label className="sr-only" htmlFor={`aula-${l.id}`}>Aula de origem da fala {idx + 1}</label>
                    <Select id={`aula-${l.id}`} className="w-auto min-w-44 max-w-full" value={l.aulaId ?? ''} disabled={!canEdit} onChange={(e) => patchLine(l.id, { aulaId: e.target.value || null }, 'aula')}>
                      <option value="">Sem aula</option>
                      {l.aulaId && !lessons.some((x) => x.id === l.aulaId) && <option value={l.aulaId}>{l.aulaId} (não existe)</option>}
                      {lessons.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                    </Select>
                    {isExample && <Badge tone="ai">Exemplo novo{kept.has(l.id) ? ' · mantido' : ''}</Badge>}
                  </div>
                  <label className="sr-only" htmlFor={`texto-${l.id}`}>Texto da fala {idx + 1}</label>
                  <Textarea
                    id={`texto-${l.id}`}
                    ref={(el) => {
                      if (el) textRefs.current.set(l.id, el);
                      else textRefs.current.delete(l.id);
                    }}
                    rows={2}
                    value={l.texto}
                    disabled={!canEdit}
                    maxLength={600}
                    onChange={(e) => patchLine(l.id, { texto: e.target.value }, 'texto')}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={cn('text-xs', len > PODCAST_LINE_MAX_CHARS ? 'font-semibold text-danger' : 'text-fg-muted')}>{len}/{PODCAST_LINE_MAX_CHARS} caracteres</span>
                    {canEdit && (
                      <div className="flex flex-wrap items-center gap-1">
                        {isExample && (
                          <>
                            <Button variant="ghost" size="sm" onClick={() => setKept((s) => new Set(s).add(l.id))} aria-label={`Manter o exemplo da fala ${idx + 1}`}>Manter</Button>
                            <Button variant="ghost" size="sm" onClick={() => textRefs.current.get(l.id)?.focus()} aria-label={`Trocar o texto do exemplo da fala ${idx + 1}`}>Trocar texto</Button>
                          </>
                        )}
                        <Button variant="ghost" size="icon" onClick={() => moveLine(l.id, -1)} disabled={idx === 0} aria-label={`Subir a fala ${idx + 1}`}><ArrowUp className="size-4" aria-hidden="true" /></Button>
                        <Button variant="ghost" size="icon" onClick={() => moveLine(l.id, 1)} disabled={idx === lines.length - 1} aria-label={`Descer a fala ${idx + 1}`}><ArrowDown className="size-4" aria-hidden="true" /></Button>
                        <Button variant="ghost" size="icon" onClick={() => insertAfter(l.id)} aria-label={`Inserir uma fala depois da fala ${idx + 1}`}><Plus className="size-4" aria-hidden="true" /></Button>
                        <Button variant="ghost" size={isExample ? 'sm' : 'icon'} onClick={() => removeLine(l.id)} aria-label={`Remover a fala ${idx + 1}`}>
                          <Trash2 className="size-4" aria-hidden="true" />{isExample ? ' Remover' : null}
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
                <div className="space-y-1.5 text-sm" aria-live="polite">
                  {issues.length === 0 ? (
                    <p className="text-fg-faint">Sem avisos.</p>
                  ) : (
                    issues.map((w, i) => (
                      <p key={i} className="rounded-lg bg-paid-soft px-2.5 py-1.5 text-paid">
                        <span className="font-medium">{CHECK_LABELS[w.tipo] ?? w.tipo}</span>
                        {'origem' in w && w.origem === 'conferencia' ? ' (conferência da IA)' : ''}: {w.explicacao}
                      </p>
                    ))
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      {error && <p role="alert" className="rounded-xl border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}

      <Card className="space-y-4" data-testid="podcast-approve">
        <h2 className="text-2xl">Aprovação</h2>
        {approvedAt ? (
          <p className="flex items-center gap-2 text-sm text-success">
            <Check className="size-4" aria-hidden="true" /> Roteiro aprovado{approvedAt.byName ? ` por ${approvedAt.byName}` : ''} em {formatDate(approvedAt.at)}.
          </p>
        ) : (
          <p className="text-sm text-fg-muted">
            Nada é gravado sem o roteiro aprovado. {totalIssues ? `Há ${totalIssues} ${totalIssues === 1 ? 'aviso' : 'avisos'}: confira antes de aprovar.` : 'Sem avisos.'}
            {emptyLines ? ` ${emptyLines === 1 ? 'Uma fala está vazia' : `${emptyLines} falas estão vazias`}: escreva ou remova.` : ''}
          </p>
        )}
        {!approvedAt && canEdit && (
          <Button onClick={() => void approve()} disabled={busy !== null || emptyLines > 0} data-testid="podcast-approve-button">{busy === 'approve' ? 'Aprovando…' : 'Aprovar roteiro'}</Button>
        )}
      </Card>

      <Card className="space-y-4" data-testid="podcast-recording">
        <div>
          <h2 className="text-2xl">Gravação</h2>
          <p className="mt-1 text-sm text-fg-muted">Duas vozes no ElevenLabs (a voz do curso conduz). O áudio vai em partes de até 2.000 caracteres, emendadas com o volume nivelado. Partes já gravadas não são pagas de novo.</p>
        </div>
        {mode === 'demo' && <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-fg-muted">Modo de demonstração: nada é chamado nem cobrado; a gravação gera um áudio de silêncio com a duração estimada, marcado como simulado.</p>}

        {job && (
          <div className={cn('space-y-2 rounded-xl border p-4 text-sm', job.status === 'failed' ? 'border-danger/30 bg-danger-soft' : 'border-line bg-surface')} role="status" aria-live="polite" data-testid="podcast-job">
            <p className="font-medium text-fg">
              {job.status === 'succeeded' ? 'Última gravação pronta' : job.status === 'failed' ? 'A última gravação falhou' : job.status === 'canceled' ? 'Gravação cancelada' : PHASE_LABEL[job.phase] ?? 'Gravando'}
              {job.simulated ? ' (simulada)' : ''} · {job.parts.recorded} de {job.parts.total} {job.parts.total === 1 ? 'parte' : 'partes'}
              {job.parts.reused ? ` (${job.parts.reused} reaproveitadas)` : ''}
            </p>
            <p className="text-fg-muted">
              Aprovada em {formatDate(job.approvedAt)}. Estimado: {usd(job.costEstimatedUsd ?? 0)} ({(job.creditsEstimated ?? 0).toLocaleString('pt-BR')} créditos).
              {job.status === 'succeeded' ? ` Real: ${usd(job.costActualUsd ?? 0)}${job.creditsActual !== null ? ` (${job.creditsActual.toLocaleString('pt-BR')} créditos cobrados)` : ''}${job.durationSeconds ? ` · ${formatPodcastDuration(job.durationSeconds)}` : ''}.` : ''}
            </p>
            {job.lastError && <p className={job.status === 'failed' ? 'text-danger' : 'text-paid'}>{job.lastError}</p>}
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                {jobOpen && <Button variant="ghost" size="sm" onClick={() => void jobAction('cancel')} disabled={busy !== null}>Cancelar gravação</Button>}
                {!jobOpen && job.resumable && job.status !== 'succeeded' && job.scriptHash === approvedHash && (
                  <Button variant="paid" size="sm" onClick={() => void jobAction('resume')} disabled={busy !== null}>{busy === 'resume' ? 'Retomando…' : 'Retomar (só as partes que faltam)'}</Button>
                )}
              </div>
            )}
          </div>
        )}

        {podcast.audio && (
          <div className="space-y-2">
            <p className="text-sm font-medium text-fg">
              Áudio {audioState === 'current' ? 'atual' : 'desatualizado'}{podcast.audio.simulated ? ' (simulado)' : ''} · {formatPodcastDuration(podcast.audio.durationSeconds)}
            </p>
            <audio controls preload="none" src={`/api/assets/${podcast.audio.assetId}`} className="w-full" />
          </div>
        )}

        {!approvedAt ? (
          <p className="text-sm text-fg-muted">Aprove o roteiro para calcular o orçamento.</p>
        ) : jobOpen ? null : audioState === 'current' && !quote ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-success">O áudio já corresponde ao roteiro aprovado.</p>
            {canEdit && <Button variant="secondary" size="sm" onClick={() => void calcQuote()} disabled={busy !== null}>Gravar de novo</Button>}
          </div>
        ) : quote ? (
          <div className="space-y-3 rounded-xl border border-paid/30 bg-paid-soft/40 p-4 text-sm" data-testid="podcast-quote">
            <ul className="space-y-1 text-fg">
              <li>{quote.parts} {quote.parts === 1 ? 'parte' : 'partes'}{quote.reusedParts ? `, ${quote.reusedParts} já ${quote.reusedParts === 1 ? 'gravada' : 'gravadas'} (sem custo)` : ''}</li>
              <li>{quote.chargedChars.toLocaleString('pt-BR')} de {quote.totalChars.toLocaleString('pt-BR')} caracteres cobrados · cerca de {quote.estimatedCredits.toLocaleString('pt-BR')} créditos do ElevenLabs</li>
              <li>Custo estimado: <span className="font-semibold">{usd(quote.simulated ? 0 : quote.estimatedUsd)}</span>{quote.simulated ? ' (demonstração)' : ''} · duração estimada {formatPodcastDuration(quote.estimatedSeconds)}</li>
              <li className="text-fg-muted">Vozes: {quote.voices.A} e {quote.voices.B}</li>
              {quote.budget && quote.budget.limitUsd !== null && (
                <li className={quote.budget.exceeded ? 'font-medium text-danger' : 'text-fg-muted'}>
                  Teto de mídia nas últimas 24 h: {usd(quote.budget.spentUsd)} de {usd(quote.budget.limitUsd)} já comprometidos{quote.budget.exceeded ? '. Esta gravação passaria do teto.' : '.'}
                </li>
              )}
            </ul>
            {canEdit && (
              <div className="flex flex-wrap gap-2">
                <Button variant="paid" onClick={() => void record()} disabled={busy !== null || !!quote.budget?.exceeded} data-testid="podcast-record">
                  {busy === 'record' ? 'Começando…' : quote.simulated ? 'Gravar (demonstração)' : `Aprovar ${usd(quote.estimatedUsd)} e gravar`}
                </Button>
                <Button variant="ghost" onClick={() => setQuote(null)} disabled={busy !== null}>Cancelar</Button>
              </div>
            )}
          </div>
        ) : (
          canEdit && <Button variant="paid" onClick={() => void calcQuote()} disabled={busy !== null} data-testid="podcast-quote-button">{busy === 'quote' ? 'Calculando…' : 'Calcular orçamento'}</Button>
        )}
      </Card>
    </div>
  );
}
