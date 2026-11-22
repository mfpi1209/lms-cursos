import Link from 'next/link';
import { getDb, identity, presenterCaptures } from '@lms/db';
import { requireStaff } from '@/server/viewer';
import { cn } from '@/lib/utils';
import { buttonVariants } from '@/components/ui/button';
import { captureDto } from '@/server/presenter-capture';
import { LibraryCrumbs } from '@/components/studio/library/crumbs';
import { PresenterCaptureList } from '@/components/studio/library/presenter-capture';
import { LIBRARY_BASE, NEW_REAL_PRESENTER_PATH } from '@/components/studio/library/sections';

export const metadata = { title: 'Apresentadores reais' };
export const dynamic = 'force-dynamic';

/**
 * Apresentadores reais já capturados (fotos, voz e autorização), com o estado de cada um e a exclusão. Rosto e voz
 * são dado pessoal sensível: a lista só aparece para quem edita (administração e autoria).
 */
export default async function RealPresentersPage() {
  const viewer = await requireStaff();
  const canEdit = identity.canEdit(viewer.role);
  const captures = canEdit ? (await presenterCaptures.listCaptures(getDb(), viewer.workspace.id)).map(captureDto) : [];
  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-3xl space-y-3">
          <LibraryCrumbs trail={[{ label: 'Cursos', href: '/estudio' }, { label: 'Modelos', href: LIBRARY_BASE }, { label: 'Apresentadores reais' }]} />
          <h1 className="text-3xl sm:text-4xl">Apresentadores reais</h1>
          <p className="text-fg-muted">Pessoas reais que autorizaram o uso do rosto e da voz. Aqui ficam guardadas as fotos, a gravação e a autorização. O avatar e a voz são gerados na página de cada apresentador, com orçamento antes.</p>
        </div>
        {canEdit && (
          <Link href={NEW_REAL_PRESENTER_PATH} className={cn(buttonVariants())} data-testid="presenter-capture-open">Novo apresentador real</Link>
        )}
      </section>
      {canEdit ? (
        <PresenterCaptureList captures={captures} />
      ) : (
        <div className="panel p-8 text-fg-muted">
          <p className="font-medium text-fg">Área restrita.</p>
          <p className="mt-2 text-sm">Fotos e voz de pessoas reais só aparecem para administração e autoria.</p>
        </div>
      )}
    </div>
  );
}
