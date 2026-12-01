import { getDb, identity, learning } from '@lms/db';
import { HttpError, type Viewer } from './viewer';

/**
 * Quem lê o mapa mental de uma matrícula (imagem e página de impressão): o próprio aluno, com a matrícula não
 * cancelada (a mesma regra dos materiais de apoio, `materials.materialReadableBy`), e a equipe do workspace do
 * curso. O mapa sai do documento da versão da matrícula, então cada aluno baixa o da versão em que está.
 */
export function canReadMindMap(viewer: Pick<Viewer, 'user' | 'role' | 'workspace'>, enr: { enrollment: { userId: string; status: string }; course: { workspaceId: string } }): boolean {
  if (enr.enrollment.userId === viewer.user.id) return enr.enrollment.status !== 'canceled';
  return identity.isStaff(viewer.role) && enr.course.workspaceId === viewer.workspace.id;
}

/** Matrícula com a versão do curso, para quem pode ler o mapa; qualquer outro caso responde 404 (não revela existência). */
export async function requireMindMapReader(viewer: Viewer, enrollmentId: string) {
  const enr = await learning.getEnrollmentWithVersion(getDb(), enrollmentId);
  if (!enr || !canReadMindMap(viewer, enr)) throw new HttpError(404, 'Matrícula não encontrada');
  return enr;
}

/** Nome do arquivo baixado: "mapa-mental-" + título do curso em minúsculas, sem acentos e com hífens. */
export function mindMapFileName(title: string, ext = 'png'): string {
  const slug = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return `mapa-mental${slug ? `-${slug}` : ''}.${ext}`;
}
