import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getDb, authoring, identity, library } from '@lms/db';
import { TEMPLATE_KIND_LABELS } from '@lms/course-schema';
import { requireStaff } from '@/server/viewer';
import { cn } from '@/lib/utils';
import { buttonVariants } from '@/components/ui/button';
import { LibraryCrumbs } from '@/components/studio/library/crumbs';
import { LibraryView, type LibraryCourse } from '@/components/studio/library/library-view';
import { LIBRARY_BASE, NEW_INSTRUCTOR_PATH, REAL_PRESENTERS_PATH, sectionBySlug } from '@/components/studio/library/sections';

export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ secao: string }> };

export async function generateMetadata({ params }: Ctx) {
  const section = sectionBySlug((await params).secao);
  return { title: section ? TEMPLATE_KIND_LABELS[section.kind] : 'Modelos' };
}

/** Uma seção da biblioteca por página (kits, instrutores, estúdios, vozes, marca, direção, alunos de teste, regras). */
export default async function LibrarySectionPage({ params }: Ctx) {
  const section = sectionBySlug((await params).secao);
  if (!section) notFound();
  const viewer = await requireStaff();
  const db = getDb();
  const canEdit = identity.canEdit(viewer.role);
  const [rows, courses] = await Promise.all([library.listTemplates(db, viewer.workspace.id), authoring.listCourses(db, viewer.workspace.id)]);
  const templates = rows.map(library.publicTemplate).map((t) => ({ ...t, updatedAt: t.updatedAt.toISOString() }));
  const courseList: LibraryCourse[] = courses.filter((c) => c.status !== 'archived').map((c) => ({ id: c.id, title: c.title }));
  const label = TEMPLATE_KIND_LABELS[section.kind];
  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-3xl space-y-3">
          <LibraryCrumbs trail={[{ label: 'Cursos', href: '/estudio' }, { label: 'Modelos', href: LIBRARY_BASE }, { label }]} />
          <h1 className="text-3xl sm:text-4xl">{label}</h1>
          <p className="text-fg-muted">{section.hint}</p>
        </div>
        {section.kind === 'presenter' && canEdit && (
          <div className="flex flex-wrap gap-3">
            <Link href={REAL_PRESENTERS_PATH} className={cn(buttonVariants({ variant: 'secondary' }))}>Apresentadores reais</Link>
            <Link href={NEW_INSTRUCTOR_PATH} className={cn(buttonVariants())} data-testid="new-instructor-open">Novo instrutor</Link>
          </div>
        )}
      </section>
      <LibraryView templates={templates} courses={courseList} canEdit={canEdit} kind={section.kind} />
    </div>
  );
}
