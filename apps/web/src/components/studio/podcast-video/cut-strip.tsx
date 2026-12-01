import * as React from 'react';
import { PODCAST_VIDEO_SHOT_REASON_LABELS, type PodcastVideoCamera, type PodcastVideoShot } from '@lms/course-schema';
import { cn } from '@/lib/utils';
import { clock, pct, seconds } from './format';

const CAMERA_COLOR: Record<PodcastVideoCamera, string> = { A: 'bg-accent', B: 'bg-ai', W: 'bg-leaf-600' };

/** Faixa horizontal do plano de cortes, colorida por câmera, com legenda e a lista recolhível dos planos. */
export function CutStrip({ shots, duration, names }: { shots: PodcastVideoShot[]; duration: number; names: { A: string; B: string } }) {
  const total = duration > 0 ? duration : shots.reduce((m, s) => Math.max(m, s.end), 0) || 1;
  const camName = (c: PodcastVideoCamera) => (c === 'W' ? 'Os dois (aberto)' : `Close de ${names[c]}`);
  const share = (c: PodcastVideoCamera) => shots.filter((s) => s.camera === c).reduce((n, s) => n + (s.end - s.start), 0) / total;
  return (
    <div className="space-y-3">
      <div
        role="img"
        aria-label={`Plano de cortes: ${shots.length} planos em ${seconds(total)}. ${(['A', 'B', 'W'] as const).map((c) => `${camName(c)}: ${pct(share(c))}`).join('; ')}.`}
        className="flex h-8 w-full overflow-hidden rounded-md border border-line"
      >
        {shots.map((s) => (
          <span
            key={s.index}
            title={`${clock(s.start)} · ${camName(s.camera)} · ${PODCAST_VIDEO_SHOT_REASON_LABELS[s.reason]}`}
            className={cn('h-full border-r border-bg/40 last:border-r-0', CAMERA_COLOR[s.camera])}
            style={{ width: `${Math.max(0, ((s.end - s.start) / total) * 100)}%` }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-fg-muted" aria-label="Legenda das câmeras">
        {(['A', 'B', 'W'] as const).map((c) => (
          <li key={c} className="flex items-center gap-2">
            <span aria-hidden="true" className={cn('size-3 rounded-sm', CAMERA_COLOR[c])} />
            {camName(c)} ({pct(share(c))})
          </li>
        ))}
      </ul>
      <details className="rounded-xl border border-line bg-surface-2 p-3 text-sm">
        <summary className="cursor-pointer font-medium text-fg">Ver os {shots.length} planos um a um</summary>
        <div className="mt-3 max-h-80 overflow-auto">
          <table className="w-full text-left">
            <thead className="text-fg-muted">
              <tr>
                <th scope="col" className="py-1 pr-3 font-medium">Início</th>
                <th scope="col" className="py-1 pr-3 font-medium">Duração</th>
                <th scope="col" className="py-1 pr-3 font-medium">Câmera</th>
                <th scope="col" className="py-1 font-medium">Motivo</th>
              </tr>
            </thead>
            <tbody>
              {shots.map((s) => (
                <tr key={s.index} className="border-t border-line">
                  <td className="py-1 pr-3 tabular-nums">{clock(s.start)}</td>
                  <td className="py-1 pr-3 tabular-nums">{(s.end - s.start).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} s</td>
                  <td className="py-1 pr-3">{camName(s.camera)}</td>
                  <td className="py-1">{PODCAST_VIDEO_SHOT_REASON_LABELS[s.reason]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
