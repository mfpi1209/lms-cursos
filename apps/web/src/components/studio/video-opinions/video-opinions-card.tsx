'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, ArrowUpDown, ThumbsDown, ThumbsUp } from 'lucide-react';
import { Badge } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { sortOpinionRows, type OpinionSortKey, type SortDir, type VideoOpinions } from './opinions-model';

const COLUMNS: Array<{ key: OpinionSortKey; label: string; numeric: boolean; firstDir: SortDir }> = [
  { key: 'course', label: 'Aula e cena', numeric: false, firstDir: 'asc' },
  { key: 'up', label: 'Gostei', numeric: true, firstDir: 'desc' },
  { key: 'down', label: 'Não gostei', numeric: true, firstDir: 'desc' },
  { key: 'approval', label: 'Aprovação', numeric: true, firstDir: 'asc' },
];

const num = (n: number) => n.toLocaleString('pt-BR');

/**
 * "Opinião dos alunos sobre os vídeos": totais de gostei e não gostei do curso e uma tabela por aula e cena,
 * ordenável, com as cenas de mais "não gostei" primeiro. Só números agrupados (ver `opinions-model.ts`): nunca
 * quem reagiu, e nada abaixo do grupo mínimo de pessoas.
 */
export function VideoOpinionsCard({ courseId, data, headingLevel = 'h2', className }: { courseId: string; data: VideoOpinions; headingLevel?: 'h2' | 'h3'; className?: string }) {
  const Heading = headingLevel;
  const headingId = React.useId();
  const [sort, setSort] = React.useState<{ key: OpinionSortKey; dir: SortDir }>({ key: 'down', dir: 'desc' });
  const rows = React.useMemo(() => sortOpinionRows(data.rows, sort.key, sort.dir), [data.rows, sort]);
  const base = `/estudio/cursos/${courseId}`;
  const olderAny = data.rows.some((r) => r.olderRecording);

  const sortBy = (key: OpinionSortKey) => {
    const col = COLUMNS.find((c) => c.key === key)!;
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: col.firstDir }));
  };

  return (
    <section aria-labelledby={headingId} data-testid="video-opinions" data-state={data.empty ? 'empty' : 'ready'} className={cn('panel space-y-5 p-5 sm:p-6', className)}>
      <header className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
        <Heading id={headingId} className="flex items-center gap-2 text-xl sm:text-2xl">
          <ThumbsUp className="h-5 w-5 shrink-0 text-accent" aria-hidden="true" />
          Opinião dos alunos sobre os vídeos
        </Heading>
        <span className="text-sm text-fg-faint">Gostei e não gostei marcados pelos alunos abaixo de cada vídeo. Sem nomes.</span>
      </header>

      {data.empty ? (
        <p className="text-fg-muted" data-testid="video-opinions-empty">
          Ainda não há opiniões. Elas aparecem aqui quando os alunos marcarem gostei ou não gostei nos vídeos da versão publicada.
        </p>
      ) : (
        <>
          {data.totals ? (
            <dl className="flex flex-wrap gap-x-10 gap-y-3" data-testid="video-opinions-totals">
              <div>
                <dt className="text-sm text-fg-faint">Gostei</dt>
                <dd className="mt-1 flex items-center gap-2 font-display text-2xl font-bold tabular-nums text-fg">
                  <ThumbsUp className="h-5 w-5 text-fg-muted" aria-hidden="true" /> {num(data.totals.up)}
                </dd>
              </div>
              <div>
                <dt className="text-sm text-fg-faint">Não gostei</dt>
                <dd className="mt-1 flex items-center gap-2 font-display text-2xl font-bold tabular-nums text-fg">
                  <ThumbsDown className="h-5 w-5 text-fg-muted" aria-hidden="true" /> {num(data.totals.down)}
                </dd>
              </div>
              <div>
                <dt className="text-sm text-fg-faint">Aprovação</dt>
                <dd className="mt-1 font-display text-2xl font-bold tabular-nums text-fg">{data.totals.approval}%</dd>
              </div>
            </dl>
          ) : (
            <p className="text-fg-muted" data-testid="video-opinions-few">
              Poucas opiniões ainda. Os números aparecem quando pelo menos {data.minGroup} alunos tiverem opinado, para ninguém ser identificado.
            </p>
          )}
          {data.fewScenes > 0 && (
            <p className="text-sm text-fg-muted">
              {data.fewScenes === 1 ? '1 cena tem' : `${data.fewScenes} cenas têm`} menos de {data.minGroup} opiniões: {data.fewScenes === 1 ? 'fica' : 'ficam'} fora dos totais até juntar mais.
            </p>
          )}

          {(rows.length > 0 || data.removed) && (
            <div className="-mx-5 overflow-x-auto px-5 sm:-mx-6 sm:px-6">
              <table className="w-full min-w-[34rem] border-collapse text-sm">
                <caption className="sr-only">Opinião por aula e cena{sort.key === 'down' && sort.dir === 'desc' ? ', mais não gostei primeiro' : ''}</caption>
                <thead>
                  <tr className="border-b border-line text-left text-fg-faint">
                    {COLUMNS.map((c) => {
                      const active = sort.key === c.key;
                      const Icon = active ? (sort.dir === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
                      return (
                        <th key={c.key} scope="col" aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cn('py-1 font-medium', c.numeric && 'text-right')}>
                          <button
                            type="button"
                            onClick={() => sortBy(c.key)}
                            className={cn('inline-flex min-h-11 items-center gap-1 rounded px-1 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent', active && 'text-fg')}
                            data-testid={`video-opinions-sort-${c.key}`}
                          >
                            {c.label}
                            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key} className="border-b border-line align-top" data-testid={`video-opinions-row-${r.lessonId}-${r.nodeId}`}>
                      <td className="py-2.5 pr-3">
                        <Link href={`${base}/aulas/${r.lessonId}`} className="font-medium text-fg hover:underline">
                          {r.lessonTitle}
                        </Link>
                        <span className="block text-fg-muted break-words">{r.sceneLabel}</span>
                        {r.olderRecording && (
                          <Badge tone="neutral" className="mt-1" title="Parte das opiniões foi dada antes de a cena ser regravada">
                            Inclui opiniões da gravação anterior
                          </Badge>
                        )}
                      </td>
                      {r.few ? (
                        <td colSpan={3} className="py-2.5 text-right text-fg-muted">Poucas opiniões ainda</td>
                      ) : (
                        <>
                          <td className="py-2.5 text-right tabular-nums text-fg">{num(r.up!)}</td>
                          <td className={cn('py-2.5 text-right tabular-nums', r.down! > r.up! ? 'font-semibold text-danger' : 'text-fg')}>{num(r.down!)}</td>
                          <td className="py-2.5 text-right tabular-nums text-fg">{r.approval}%</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
                {data.removed && (
                  <tfoot>
                    <tr className="text-fg-muted" data-testid="video-opinions-removed">
                      <th scope="row" className="py-2.5 pr-3 text-left font-medium">
                        Cenas que não estão mais no curso
                        <span className="block font-normal text-fg-faint">Opiniões de aulas ou cenas tiradas numa versão nova{data.removed.few ? '.' : '. Contam no total.'}</span>
                      </th>
                      {data.removed.few ? (
                        <td colSpan={3} className="py-2.5 text-right">Poucas opiniões ainda</td>
                      ) : (
                        <>
                          <td className="py-2.5 text-right tabular-nums">{num(data.removed.up!)}</td>
                          <td className="py-2.5 text-right tabular-nums">{num(data.removed.down!)}</td>
                          <td className="py-2.5 text-right tabular-nums">{data.removed.approval}%</td>
                        </>
                      )}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
          {olderAny && <p className="text-sm text-fg-faint">Cenas regravadas somam as opiniões das duas gravações.</p>}
        </>
      )}
    </section>
  );
}
