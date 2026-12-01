import { identity } from '@lms/db';
import { requireStaff } from '@/server/viewer';
import { PodcastVideoStudio } from '@/components/studio/podcast-video/podcast-video-studio';

export const metadata = { title: 'Podcast em vídeo' };
export const dynamic = 'force-dynamic';

/** Produção do podcast em vídeo do curso: dupla, formato, as duas aprovações de gasto e o episódio pronto. */
export default async function CoursePodcastVideoPage({ params }: { params: Promise<{ courseId: string }> }) {
  const viewer = await requireStaff();
  const { courseId } = await params;
  return <PodcastVideoStudio courseId={courseId} canEdit={identity.canEdit(viewer.role)} />;
}
