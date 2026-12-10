'use client';

import * as React from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, ApiError } from '@/lib/api';
import { useDraft } from './draft-provider';

/*
 * Remontar SEM CUSTO os vídeos dirigidos do curso com o motor de montagem atual (pausas maiores entre as ideias).
 * Cada cena vira um job de ajuste `remount` no worker (só ffmpeg, custo 0); o andamento aparece no painel de produção.
 */

interface Skipped { lessonId: string; nodeId: string; title: string; reason: string }
interface Result { queued: number; skipped: Skipped[] }

const message = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof Error ? e.message : fallback);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function RemountCard({ courseId, onQueued }: { courseId: string; onQueued?: () => void }) {
  const { status: draftStatus } = useDraft();
  const [scenes, setScenes] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<Result | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let alive = true;
    api<{ scenes: number }>(`/api/courses/${courseId}/media-jobs/remount`)
      .then((r) => alive && setScenes(r.scenes))
      .catch(() => alive && setScenes(0));
    return () => {
      alive = false;
    };
  }, [courseId]);

  if (!scenes) return null;

  const run = async () => {
    if (draftStatus !== 'saved') {
      setError('Espere o rascunho salvar e tente de novo.');
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const r = await api<Result>(`/api/courses/${courseId}/media-jobs/remount`, { json: {} });
      setResult(r);
      if (r.queued > 0) onQueued?.();
    } catch (e) {
      setError(message(e, 'Não foi possível pedir a remontagem'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="panel-remount" className="panel space-y-3 p-5" data-testid="remount-card">
      <div className="space-y-1">
        <h2 id="panel-remount" className="flex items-center gap-2 text-lg font-semibold text-fg">
          <RefreshCw className="h-5 w-5" aria-hidden="true" /> Atualizar o ritmo dos vídeos, sem custo
        </h2>
        <p className="text-sm text-fg-muted">
          Monta de novo {plural(scenes, 'vídeo pronto', 'vídeos prontos')} com as pausas atuais entre as ideias, usando o que já foi gravado. A fala, os cortes e o
          apresentador continuam iguais; os slides seguem as cores atuais do curso. Cena editada depois do vídeo fica de fora. Depois, publique o curso para os
          alunos verem.
        </p>
      </div>
      <Button size="sm" variant="secondary" onClick={() => void run()} disabled={busy} data-testid="remount-run">
        {busy ? 'Pedindo…' : `Remontar ${plural(scenes, 'vídeo', 'vídeos')}`}
      </Button>
      {result && (
        <div role="status" className="space-y-1 rounded-md bg-bg-2 px-3 py-2 text-sm text-fg" data-testid="remount-result">
          <p>
            {result.queued > 0
              ? `${plural(result.queued, 'vídeo entrou', 'vídeos entraram')} na fila. O andamento aparece em Produção.`
              : 'Nenhum vídeo entrou na fila.'}
          </p>
          {result.skipped.length > 0 && (
            <details>
              <summary className="cursor-pointer text-fg-muted">{plural(result.skipped.length, 'cena ficou', 'cenas ficaram')} de fora</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-fg-muted">
                {result.skipped.map((s) => (
                  <li key={`${s.lessonId}/${s.nodeId}`}>
                    {s.title}: {s.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {error && <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">{error}</p>}
    </section>
  );
}
