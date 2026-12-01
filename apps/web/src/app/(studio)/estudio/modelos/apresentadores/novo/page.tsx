import { redirect } from 'next/navigation';
import { identity } from '@lms/db';
import { requireStaff } from '@/server/viewer';
import { LibraryCrumbs } from '@/components/studio/library/crumbs';
import { PresenterCaptureCreate } from '@/components/studio/library/presenter-capture';
import { LIBRARY_BASE, REAL_PRESENTERS_PATH } from '@/components/studio/library/sections';

export const metadata = { title: 'Novo apresentador real' };

/** Criar um apresentador real: fotos, voz e autorização numa página só. Não chama fornecedor; só quem edita. */
export default async function NewRealPresenterPage() {
  const viewer = await requireStaff();
  if (!identity.canEdit(viewer.role)) redirect(REAL_PRESENTERS_PATH);
  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <section className="space-y-3">
        <LibraryCrumbs trail={[{ label: 'Cursos', href: '/estudio' }, { label: 'Modelos', href: LIBRARY_BASE }, { label: 'Apresentadores reais', href: REAL_PRESENTERS_PATH }, { label: 'Novo' }]} />
        <h1 className="text-3xl sm:text-4xl">Novo apresentador real</h1>
        <p className="max-w-prose text-fg-muted">
          Fotos do rosto e uma amostra de voz de uma pessoa que autorizou. Aqui só guardamos: nada é enviado a fornecedor nem cobrado. Depois de salvar, o avatar e a voz são gerados na página do apresentador, com orçamento e aprovação antes.
        </p>
      </section>
      <PresenterCaptureCreate />
    </div>
  );
}
