import { identity } from '@lms/db';
import { requireStaff } from '@/server/viewer';
import { PodcastReview } from './podcast-review';

export const metadata = { title: 'Podcast do curso' };
export const dynamic = 'force-dynamic';

/** Revisão do roteiro do podcast (obrigatória), aprovação, orçamento e gravação. */
export default async function CoursePodcastPage({ params }: { params: Promise<{ courseId: string }> }) {
  const viewer = await requireStaff();
  const { courseId } = await params;
  return <PodcastReview courseId={courseId} canEdit={identity.canEdit(viewer.role)} />;
}
