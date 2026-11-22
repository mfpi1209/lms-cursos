import Link from 'next/link';
import { getDb, identity, library, presenterCaptures } from '@lms/db';
import { TEMPLATE_KIND_LABELS } from '@lms/course-schema';
import { requireStaff } from '@/server/viewer';
import { LibraryCrumbs } from '@/components/studio/library/crumbs';
import { LIBRARY_BASE, LIBRARY_SECTIONS, NEW_INSTRUCTOR_PATH, NEW_REAL_PRESENTER_PATH, REAL_PRESENTERS_PATH } from '@/components/studio/library/sections';

export const metadata = { title: 'Modelos' };
export const dynamic = 'force-dynamic';

const card = 'panel group flex min-h-28 flex-col gap-1.5 p-5 transition-colors hover:border-fg/30';

/**
 * Índice da biblioteca de modelos do workspace. Cada coisa tem a sua página: criar (instrutor fictício, apresentador
 * real) e uma página por tipo de modelo já existente (kits, instrutores, estúdios, vozes, marca, direção, alunos de
 * teste e regras). Aqui só os atalhos e as quantidades.
 */
export default async function ModelosPage() {
  const viewer = await requireStaff();
  const db = getDb();
  const canEdit = identity.canEdit(viewer.role);
  const [rows, captures] = await Promise.all([
    library.listTemplates(db, viewer.workspace.id),
    // apresentadores reais (fotos e voz de uma pessoa): só para quem edita
    canEdit ? presenterCaptures.listCaptures(db, viewer.workspace.id) : Promise.resolve([]),
  ]);
  const count = (kind: string) => rows.filter((r) => r.kind === kind).length;
  return (
    <div className="space-y-10">
      <section className="max-w-3xl space-y-4">
        <LibraryCrumbs trail={[{ label: 'Cursos', href: '/estudio' }, { label: 'Modelos' }]} />
        <p className="eyebrow">Biblioteca do workspace</p>
        <h1>Modelos prontos</h1>
        <p className="text-lg text-fg-muted">Peças já aprovadas para montar o próximo curso. Usar um modelo só copia os dados para o rascunho; nenhum vídeo é gerado e nada é cobrado.</p>
      </section>

      {canEdit && (
        <section className="space-y-4" aria-labelledby="modelos-criar">
          <h2 id="modelos-criar" className="text-2xl">Criar</h2>
          <ul className="grid gap-4 sm:grid-cols-2">
            <li>
              <Link href={NEW_INSTRUCTOR_PATH} className={card} data-testid="hub-new-instructor">
                <span className="font-display text-lg font-semibold group-hover:underline">Novo instrutor</span>
                <span className="text-sm text-fg-muted">Personagem fictício descrito em texto, com 3 câmeras num estúdio. Pago, com orçamento antes.</span>
              </Link>
            </li>
            <li>
              <Link href={NEW_REAL_PRESENTER_PATH} className={card} data-testid="hub-new-real-presenter">
                <span className="font-display text-lg font-semibold group-hover:underline">Novo apresentador real</span>
                <span className="text-sm text-fg-muted">Fotos e voz de uma pessoa que autorizou. Grátis: aqui só guardamos; gerar o avatar é outro passo.</span>
              </Link>
            </li>
          </ul>
        </section>
      )}

      <section className="space-y-4" aria-labelledby="modelos-existentes">
        <h2 id="modelos-existentes" className="text-2xl">O que já existe</h2>
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {LIBRARY_SECTIONS.map((s) => (
            <li key={s.kind}>
              <Link href={`${LIBRARY_BASE}/${s.slug}`} className={card} data-testid={`hub-${s.slug}`}>
                <span className="flex items-baseline justify-between gap-3">
                  <span className="font-display text-lg font-semibold group-hover:underline">{TEMPLATE_KIND_LABELS[s.kind]}</span>
                  <span className="text-sm text-fg-faint">{count(s.kind)}</span>
                </span>
                <span className="text-sm text-fg-muted">{s.hint}</span>
              </Link>
            </li>
          ))}
          {canEdit && (
            <li>
              <Link href={REAL_PRESENTERS_PATH} className={card} data-testid="hub-apresentadores">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="font-display text-lg font-semibold group-hover:underline">Apresentadores reais</span>
                  <span className="text-sm text-fg-faint">{captures.length}</span>
                </span>
                <span className="text-sm text-fg-muted">Pessoas reais que autorizaram o uso do rosto e da voz, com as fotos, a gravação e o estado de cada uma.</span>
              </Link>
            </li>
          )}
        </ul>
      </section>
    </div>
  );
}
