import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { mindMapOf } from '@lms/course-schema';
import { DomainError } from '@lms/db';
import { MAIN_CONTENT_ID, SkipLink } from '@/components/ui/skip-link';
import { BrandLogo } from '@/components/brand-logo';
import { getBrand } from '@/config/brand';
import { getViewer, HttpError } from '@/server/viewer';
import { requireMindMapReader } from '@/server/mind-map';
import { PrintButton } from '@/app/selo/[code]/certificado/print-button';
import { MindMapRadialSvg } from '@/components/mind-map/mind-map-radial-svg';
import { radialInputOf, radialLayout } from '@/components/mind-map/radial-geometry';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  return { title: 'Mapa mental · imprimir', robots: { index: false, follow: false } };
}

/**
 * Mapa mental do curso para imprimir ou salvar em PDF (A4 deitada), no padrão da folha do certificado: o botão
 * abre a caixa de impressão do navegador. Primeira folha: o mapa radial aberto (todas as ideias-chave à vista,
 * cores de folha branca); depois, a lista de tópicos. Mesma permissão da imagem: o aluno da matrícula (não cancelada) e a
 * equipe do workspace; os demais não veem a página (404).
 */
export default async function MindMapPrintPage({ params }: { params: Promise<{ enrollmentId: string }> }) {
  const { enrollmentId } = await params;
  const viewer = await getViewer();
  if (!viewer) redirect('/login');
  let enr: Awaited<ReturnType<typeof requireMindMapReader>>;
  try {
    enr = await requireMindMapReader(viewer, enrollmentId);
  } catch (e) {
    if ((e instanceof HttpError && e.status === 404) || (e instanceof DomainError && e.code === 'NOT_FOUND')) notFound();
    throw e;
  }
  const { course, document } = enr;
  const brand = getBrand(course.workspaceId);
  const map = mindMapOf(document);
  const radial = radialLayout(radialInputOf(map), 'open');
  const lessonCount = map.children.reduce((a, m) => a + m.children.length, 0);
  const own = enr.enrollment.userId === viewer.user.id;

  return (
    <div className="mm-page theme-platform min-h-dvh bg-bg text-fg">
      <style>{MIND_MAP_PRINT_CSS}</style>
      <div className="mm-noprint">
        <SkipLink />
      </div>
      <header className="mm-noprint border-b border-line">
        <div className="mx-auto flex h-16 max-w-[1000px] items-center px-4 sm:px-8">
          <BrandLogo brand={brand} height={24} />
        </div>
      </header>
      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="mm-main mx-auto max-w-[1000px] px-4 py-8 outline-none sm:px-8 sm:py-10">
        <div className="mm-noprint mb-6 flex flex-wrap items-center justify-between gap-4">
          {own ? (
            <Link href={`/aprender/${enrollmentId}#mapa-mental`} className="inline-flex min-h-11 items-center rounded-md text-[15px] text-fg-muted underline-offset-4 hover:underline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-accent">
              Voltar ao curso
            </Link>
          ) : (
            <span />
          )}
          <PrintButton />
        </div>

        <article className="mm-sheet rounded-[18px] border border-line bg-surface p-6 sm:p-10" aria-labelledby="mm-title" data-testid="mind-map-print">
          <p className="text-sm font-semibold uppercase tracking-wide text-fg-muted">Mapa mental do curso</p>
          <h1 id="mm-title" className="mt-1 text-[30px]! font-bold! leading-tight text-fg sm:text-[36px]!">{map.label}</h1>
          <p className="mt-2 text-[15px] text-fg-muted">
            {map.children.length} {map.children.length === 1 ? 'módulo' : 'módulos'} · {lessonCount} {lessonCount === 1 ? 'aula' : 'aulas'} · {brand.name}
          </p>

          {radial.lessons.length > 0 && (
            <figure className="mm-radial mt-8 overflow-hidden rounded-[14px] border border-line bg-white">
              <MindMapRadialSvg layout={radial} palette="paper" idPrefix="mm-print" title={`Mapa mental do curso ${map.label}`} style={{ width: '100%', height: 'auto' }} />
            </figure>
          )}

          <h2 className="mm-topics mt-10 text-xl! font-semibold! text-fg">Lista de tópicos</h2>
          <ol className="mt-4 space-y-6">
            {map.children.map((mod, mi) => (
              <li key={mod.id} className="mm-module break-inside-avoid rounded-[14px] border border-line p-5">
                <h2 className="text-[13px]! font-semibold! uppercase tracking-wide text-fg-muted">Módulo {mi + 1}</h2>
                <p className="mt-0.5 text-xl font-semibold leading-snug text-fg">{mod.label}</p>
                <ol className="mt-4 space-y-4 border-l-2 border-line pl-5">
                  {mod.children.map((lesson, li) => (
                    <li key={lesson.id} className="break-inside-avoid">
                      <h3 className="text-base! font-semibold! leading-snug text-fg">
                        Aula {li + 1} · {lesson.label}
                      </h3>
                      {lesson.children.length > 0 && (
                        <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[15px] leading-relaxed text-fg-muted">
                          {lesson.children.map((idea) => (
                            <li key={idea.id}>{idea.label}</li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        </article>
      </main>
    </div>
  );
}

const MIND_MAP_PRINT_CSS = `
@page { size: A4 landscape; margin: 10mm; }
@media print {
  html, body { background: #fff !important; margin: 0 !important; padding: 0 !important; }
  .mm-noprint { display: none !important; }
  .mm-page { background: #fff !important; min-height: 0 !important; color: #1D1E4C !important; color-scheme: light; }
  .mm-main { max-width: none !important; margin: 0 !important; padding: 0 !important; }
  .mm-sheet { border: 0 !important; padding: 0 !important; border-radius: 0 !important; background: #fff !important; }
  .mm-module, .mm-radial { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .mm-radial { border: 0 !important; border-radius: 0 !important; margin-top: 4mm !important; break-after: page; break-inside: avoid; }
  .mm-radial svg { max-height: 172mm; }
  .mm-topics { margin-top: 0 !important; }
}
`;
