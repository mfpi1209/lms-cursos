import { redirect } from 'next/navigation';
import { getDb, identity, library } from '@lms/db';
import { requireStaff } from '@/server/viewer';
import { LibraryCrumbs } from '@/components/studio/library/crumbs';
import { NewInstructorPanel } from '@/components/studio/library/new-instructor';
import { LIBRARY_BASE, sectionPath } from '@/components/studio/library/sections';

export const metadata = { title: 'Novo instrutor' };
export const dynamic = 'force-dynamic';

/** Criar um instrutor fictício (personagem por texto + 3 câmeras + voz). Pago, com orçamento antes; só quem edita. */
export default async function NewInstructorPage() {
  const viewer = await requireStaff();
  if (!identity.canEdit(viewer.role)) redirect(sectionPath('presenter'));
  const rows = await library.listTemplates(getDb(), viewer.workspace.id);
  const templates = rows.map(library.publicTemplate).map((t) => ({ ...t, updatedAt: t.updatedAt.toISOString() }));
  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <section className="space-y-3">
        <LibraryCrumbs trail={[{ label: 'Cursos', href: '/estudio' }, { label: 'Modelos', href: LIBRARY_BASE }, { label: 'Instrutores', href: sectionPath('presenter') }, { label: 'Novo' }]} />
        <h1 className="text-3xl sm:text-4xl">Novo instrutor</h1>
        <p className="max-w-prose text-fg-muted">
          Descreva um personagem fictício. O HeyGen cria o rosto só a partir do texto e depois gera as 3 câmeras dentro do estúdio (esquerda, direita e 3/4). No fim, o instrutor e um kit pronto entram na biblioteca. É pago: o orçamento aparece antes e nada é pedido sem a sua aprovação.
        </p>
      </section>
      <NewInstructorPanel templates={templates} mode="create" />
    </div>
  );
}
