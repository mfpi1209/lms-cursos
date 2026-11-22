import Link from 'next/link';
import { Printer } from 'lucide-react';
import type { MindMapNode } from '@lms/course-schema';
import { MindMapViews } from '@/components/mind-map/mind-map-views';
import { RadialDownloadButton } from '@/components/mind-map/radial-download';
import type { LessonProgress } from '@/components/mind-map/mind-map-radial-svg';
import { cn } from '@/lib/utils';

/**
 * Bloco "Mapa mental do curso" da página do curso: o mapa radial (padrão em bloco largo), a trilha (padrão no
 * celular) e a lista que abre e fecha, com o progresso do aluno em cada aula. Dois jeitos de levar: a imagem PNG
 * do radial aberto (gerada no navegador; se falhar, a do servidor) e a página para imprimir ou salvar em PDF.
 * Curso sem aulas: não aparece.
 */
export function CourseMindMap({ enrollmentId, map, lessonHrefs, progress }: { enrollmentId: string; map: MindMapNode; lessonHrefs: Readonly<Record<string, string>>; progress?: Readonly<Record<string, LessonProgress>> }) {
  if (!map.children.length) return null;
  return (
    <section id="mapa-mental" aria-labelledby="mind-map-heading" className="scroll-mt-6 space-y-4" data-testid="course-mind-map">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="mind-map-heading" className="text-[28px] leading-tight text-fg sm:text-[32px]">
            Mapa mental do curso
          </h2>
          <p className="mt-1 max-w-prose text-[15px] text-fg-muted">O curso inteiro numa página: módulos, aulas e as ideias-chave de cada aula. Toque numa aula para ver as ideias e abrir.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <RadialDownloadButton map={map} fallbackHref={`/api/enrollments/${enrollmentId}/mapa-mental`} className={btn} />
          <Link href={`/mapa-mental/${enrollmentId}/imprimir`} className={btn} data-testid="mind-map-print">
            <Printer className="size-4" aria-hidden="true" />
            Imprimir ou salvar em PDF
          </Link>
        </div>
      </div>
      <MindMapViews map={map} lessonHrefs={lessonHrefs} {...(progress ? { progress } : {})} idPrefix="mapa-mental" />
    </section>
  );
}

const btn = cn(
  'inline-flex min-h-11 items-center gap-1.5 rounded-[12px] border border-line-strong px-3.5 text-sm font-medium text-fg',
  'hover:border-fg/40 hover:bg-fg/5 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-60',
);
