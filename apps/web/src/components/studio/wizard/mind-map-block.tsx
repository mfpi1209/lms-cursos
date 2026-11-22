'use client';

import * as React from 'react';
import { Network, Sparkles } from 'lucide-react';
import { buildMindMapSkeleton, hasMindMapIdeas, mergeMindMapIdeas, mindMapOf, type MindMapLessonIdeas } from '@lms/course-schema';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { useDraft } from '@/components/studio/draft-provider';
import { MindMapTree } from '@/components/mind-map/mind-map-tree';
import { MindMapRadial } from '@/components/mind-map/mind-map-radial';
import { lessonStats } from './wizard-state';
import {
  ApplyConflict,
  RUN_ACTIVE,
  cancelRun,
  errorMessage,
  formatElapsed,
  isStalled,
  useAiCapabilities,
  useApplyProposals,
  useElapsedSeconds,
  type AgentProposal,
  type AgentRun,
} from './agent-api';

const POLL_MS = 2500;

interface MindMapPayload {
  lessons: MindMapLessonIdeas[];
}
interface MindMapSummary {
  lessons?: number;
  ideas?: number;
  requested?: number;
  skippedLessonIds?: string[];
}

/**
 * "Mapa mental do curso" no passo Publicar: mostra o mapa atual (o esqueleto sai do curso; as ideias-chave, da
 * IA), pede as ideias-chave (tarefa `mind_map`), mostra a prévia da proposta e aplica. Nada muda no curso até
 * aplicar; o mapa entra na versão publicada junto com o resto.
 */
export function MindMapBlock() {
  const { courseId, document: doc } = useDraft();
  const ai = useAiCapabilities();
  const { applyOne, reject } = useApplyProposals();
  const [run, setRun] = React.useState<AgentRun | null>(null);
  const [proposal, setProposal] = React.useState<AgentProposal<MindMapPayload, MindMapSummary> | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<'start' | 'apply' | 'reject' | 'cancel' | null>(null);
  const [conflict, setConflict] = React.useState<string | null>(null);
  const [applied, setApplied] = React.useState(false);

  const active = !!run && RUN_ACTIVE.has(run.status);
  const elapsed = useElapsedSeconds(run?.createdAt, active);
  const stalled = isStalled(run, elapsed);
  const lessonsWithScenes = doc.modules.flatMap((m) => m.lessons).filter((l) => !lessonStats(l).empty).length;
  const current = React.useMemo(() => mindMapOf(doc), [doc]);
  const preview = React.useMemo(() => (proposal ? mergeMindMapIdeas(buildMindMapSkeleton(doc), new Map(proposal.payload.lessons.map((l) => [l.lessonId, l.ideas]))) : null), [doc, proposal]);

  // Ao abrir o passo, recupera o último pedido do mapa (em andamento, ou com proposta ainda pendente).
  React.useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await api<{ runs: AgentRun[] }>(`/api/courses/${courseId}/agent/runs`);
        const last = r.runs.find((x) => x.task === 'mind_map');
        if (!last) return;
        let p: AgentProposal<MindMapPayload, MindMapSummary> | null = null;
        if (last.status === 'succeeded' && last.proposalId) {
          const got = (await api<{ proposal: AgentProposal<MindMapPayload, MindMapSummary> }>(`/api/agent-proposals/${last.proposalId}`)).proposal;
          if (got.status === 'proposed' || got.status === 'conflict') p = got;
        }
        if (!alive) return;
        if (p) setProposal(p);
        if (RUN_ACTIVE.has(last.status) || p) setRun(last);
      } catch {
        /* sem histórico */
      }
    })();
    return () => {
      alive = false;
    };
  }, [courseId]);

  // Acompanha o pedido até sair da fila ou terminar.
  React.useEffect(() => {
    if (!run || !RUN_ACTIVE.has(run.status)) return;
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const r = await api<{ run: AgentRun }>(`/api/agent-runs/${run.id}`);
        let p: AgentProposal<MindMapPayload, MindMapSummary> | null = null;
        if (r.run.status === 'succeeded' && r.run.proposalId) {
          p = (await api<{ proposal: AgentProposal<MindMapPayload, MindMapSummary> }>(`/api/agent-proposals/${r.run.proposalId}`)).proposal;
        }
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
    setConflict(null);
    setApplied(false);
    try {
      const r = await api<{ run: { id: string; status: 'queued' } }>(`/api/courses/${courseId}/agent/mind-map`, { json: {} });
      setRun({ id: r.run.id, task: 'mind_map', status: 'queued', provider: ai.caps?.provider ?? '', model: ai.caps?.model ?? '', createdAt: new Date().toISOString() });
      setProposal(null);
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível pedir as ideias-chave'));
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

  const apply = async (force = false) => {
    if (!proposal) return;
    setBusy('apply');
    setError(null);
    try {
      await applyOne(proposal.id, force ? { force: true } : {});
      setProposal(null);
      setRun(null);
      setConflict(null);
      setApplied(true);
    } catch (e) {
      if (e instanceof ApplyConflict && e.refusal.kind === 'conflict') setConflict(e.message);
      else setError(errorMessage(e, 'Não foi possível aplicar as ideias-chave'));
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
      setConflict(null);
      setBusy(null);
    }
  };

  const skipped = proposal?.summary.skippedLessonIds?.length ?? 0;

  return (
    <section aria-labelledby="mind-map-title" className="space-y-4" data-testid="review-mind-map">
      <div className="flex items-center gap-2.5">
        <span className="grid h-9 w-9 place-items-center rounded-xl bg-ai-soft text-ai"><Network className="h-5 w-5" aria-hidden="true" /></span>
        <div>
          <h2 id="mind-map-title" className="font-display text-xl font-bold">Mapa mental do curso</h2>
          <p className="text-sm text-fg-muted">O aluno vê e baixa o mapa na página do curso. Módulos e aulas saem do próprio curso; as ideias-chave de cada aula são escritas pela IA a partir do texto da aula.</p>
        </div>
      </div>

      <div className="space-y-4 rounded-xl border border-line bg-bg-2 p-5">
        {error && <p role="alert" className="rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}
        {applied && !proposal && <p role="status" className="rounded-lg bg-success-soft px-3 py-2 text-sm text-success">Ideias-chave aplicadas. Elas entram na próxima versão publicada.</p>}

        {proposal && preview ? (
          <div className="space-y-4" data-testid="mind-map-proposal">
            <p className="text-sm text-fg">
              <span className="font-semibold">Prévia:</span> {proposal.summary.ideas ?? 0} ideias-chave em {proposal.summary.lessons ?? 0} {proposal.summary.lessons === 1 ? 'aula' : 'aulas'}.
              {skipped > 0 && ` ${skipped} ${skipped === 1 ? 'aula ficou' : 'aulas ficaram'} sem ideias (a IA não achou ideias que estivessem no texto); no mapa, elas aparecem só com o título.`}
              {' '}Nada muda no curso até você aplicar.
            </p>
            <MindMapRadial map={preview} size="compact" idPrefix="mapa-previa" />
            <details className="rounded-xl border border-line bg-surface px-4 py-1">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-fg">Ver a prévia como lista</summary>
              <div className="pb-4">
                <MindMapTree map={preview} idPrefix="mapa-previa-lista" showOutline={false} />
              </div>
            </details>
            {conflict ? (
              <div role="alert" className="space-y-2 rounded-xl bg-paid-soft p-3 text-sm text-paid" data-testid="mind-map-conflict">
                <p>{conflict}</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="paid" size="sm" disabled={busy !== null} onClick={() => void apply(true)}>Aplicar mesmo assim</Button>
                  <Button variant="ai" size="sm" disabled={busy !== null} onClick={() => void start()}>
                    <Sparkles className="h-4 w-4" aria-hidden="true" /> Pedir de novo
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => void apply()} disabled={busy !== null} data-testid="mind-map-apply">{busy === 'apply' ? 'Aplicando…' : 'Aplicar ao curso'}</Button>
                <Button variant="ai" onClick={() => void start()} disabled={busy !== null}>
                  <Sparkles className="h-4 w-4" aria-hidden="true" /> Pedir outras ideias
                </Button>
                <Button variant="ghost" onClick={() => void discard()} disabled={busy !== null}>Descartar</Button>
              </div>
            )}
          </div>
        ) : active ? (
          <div className="space-y-2" role="status" aria-live="polite" data-testid="mind-map-running">
            <p className="text-sm text-fg">{run?.status === 'queued' ? 'Na fila' : 'Escrevendo as ideias-chave'} · {formatElapsed(elapsed)}</p>
            {stalled && <p className="text-sm text-paid">O pedido está na fila há mais de 2 minutos. O worker pode estar parado.</p>}
            <Button variant="ghost" size="sm" onClick={() => void cancel()} disabled={busy !== null}>Cancelar</Button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-fg-muted">
              {hasMindMapIdeas(doc) ? 'O mapa já tem ideias-chave. Peça de novo se o texto das aulas mudou.' : 'Sem ideias-chave ainda: o aluno vê só módulos e aulas.'}
              {run?.status === 'failed' && run.error ? <span className="text-danger"> O último pedido falhou: {run.error}</span> : null}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="ai" onClick={() => void start()} disabled={busy !== null || !ai.configured || lessonsWithScenes === 0} data-testid="mind-map-generate">
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {busy === 'start' ? 'Pedindo…' : 'Gerar ideias-chave do mapa mental'}
              </Button>
              <p className="text-xs text-fg-muted">{lessonsWithScenes === 0 ? 'Escreva as aulas antes.' : ai.caps?.provider === 'fake' ? 'Modo de demonstração: ideias-modelo tiradas das primeiras frases de cada aula.' : 'Usa só a IA de texto: centavos de dólar por curso.'}</p>
            </div>
          </div>
        )}

        {!proposal && current.children.length > 0 && (
          <div className="space-y-3" data-testid="mind-map-current">
            <p className="text-sm font-medium text-fg">O mapa como o aluno vê agora</p>
            <MindMapRadial map={current} size="compact" idPrefix="mapa-atual" />
            <details className="rounded-xl border border-line bg-surface px-4 py-1">
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-fg">Ver como lista</summary>
              <div className="pb-4">
                <MindMapTree map={current} idPrefix="mapa-atual-lista" showOutline={false} />
              </div>
            </details>
          </div>
        )}
      </div>
    </section>
  );
}
