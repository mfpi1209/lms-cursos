import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CourseDocumentSchema, richTextFromPlain, withMindMapIdeas } from '@lms/course-schema';
import { canReadMindMap, mindMapFileName } from '@/server/mind-map';

/**
 * GET /api/enrollments/[enrollmentId]/mapa-mental: PNG do mapa mental. Viewer e matrícula simulados; a regra de
 * leitura (`canReadMindMap`), a árvore (`mindMapOf`, `mindMapImageTree`) e a rasterização (`ImageResponse`) são
 * as de verdade.
 */
const graph = {
  schemaVersion: 1,
  startNodeId: 'c1',
  nodes: [
    { id: 'c1', type: 'content', body: richTextFromPlain('Leia o site da empresa antes da entrevista.') },
    { id: 'fim', type: 'end', summary: richTextFromPlain('Fim') },
  ],
  edges: [{ id: 'e1', from: 'c1', to: 'fim' }],
};
const doc = withMindMapIdeas(
  CourseDocumentSchema.parse({ schemaVersion: 1, title: 'Entrevista de Emprego: Primeiros Passos', modules: [{ id: 'm1', title: 'Antes', lessons: [{ id: 'aula_1', title: 'Pesquisar a empresa', graph }] }] }),
  [{ lessonId: 'aula_1', ideas: ['Leia o site da empresa', 'Anote duas perguntas'] }],
);

let viewer = { user: { id: 'usr_aluna', name: 'Aluna', email: 'a@x.test' }, workspace: { id: 'wsp_1', name: 'Demo', slug: 'demo', branding: {} }, role: 'student' as string };
let enrollment: { id: string; userId: string; status: string } | null = { id: 'enr_1', userId: 'usr_aluna', status: 'active' };

vi.mock('@/server/viewer', async () => {
  const actual = await vi.importActual<typeof import('@/server/viewer')>('@/server/viewer');
  return { ...actual, requireViewer: async () => viewer };
});
vi.mock('@lms/db', async () => {
  const actual = await vi.importActual<typeof import('@lms/db')>('@lms/db');
  return {
    ...actual,
    getDb: () => ({}),
    learning: { ...actual.learning, getEnrollmentWithVersion: async () => (enrollment ? { enrollment, version: { id: 'ver_1' }, course: { id: 'crs_1', title: doc.title, workspaceId: 'wsp_1' }, document: doc } : null) },
  };
});

const { GET } = await import('./route');
const call = () => GET(new Request('http://x/api/enrollments/enr_1/mapa-mental'), { params: Promise.resolve({ enrollmentId: 'enr_1' }) });

beforeEach(() => {
  viewer = { ...viewer, user: { ...viewer.user, id: 'usr_aluna' }, workspace: { ...viewer.workspace, id: 'wsp_1' }, role: 'student' };
  enrollment = { id: 'enr_1', userId: 'usr_aluna', status: 'active' };
});

describe('download do mapa mental (PNG)', () => {
  it('o aluno da matrícula baixa o PNG com o título do curso no nome', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="mapa-mental-entrevista-de-emprego-primeiros-passos.png"');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Buffer.from(bytes.slice(0, 8)).toString('hex')).toBe('89504e470d0a1a0a');
  }, 30_000);

  it('outro aluno, matrícula cancelada ou inexistente: 404', async () => {
    viewer = { ...viewer, user: { ...viewer.user, id: 'usr_outra' } };
    expect((await call()).status).toBe(404);
    viewer = { ...viewer, user: { ...viewer.user, id: 'usr_aluna' } };
    enrollment = { id: 'enr_1', userId: 'usr_aluna', status: 'canceled' };
    expect((await call()).status).toBe(404);
    enrollment = null;
    expect((await call()).status).toBe(404);
  });

  it('a equipe do workspace do curso baixa; equipe de outro workspace, não', async () => {
    viewer = { ...viewer, user: { ...viewer.user, id: 'usr_autora' }, role: 'author' };
    expect((await call()).status).toBe(200);
    viewer = { ...viewer, workspace: { ...viewer.workspace, id: 'wsp_2' } };
    expect((await call()).status).toBe(404);
  }, 30_000);
});

describe('regra de leitura e nome do arquivo', () => {
  const base = { user: { id: 'u1' }, role: 'student', workspace: { id: 'w1' } } as never;
  it('canReadMindMap', () => {
    expect(canReadMindMap(base, { enrollment: { userId: 'u1', status: 'completed' }, course: { workspaceId: 'w1' } })).toBe(true);
    expect(canReadMindMap(base, { enrollment: { userId: 'u1', status: 'canceled' }, course: { workspaceId: 'w1' } })).toBe(false);
    expect(canReadMindMap(base, { enrollment: { userId: 'u2', status: 'active' }, course: { workspaceId: 'w1' } })).toBe(false);
    expect(canReadMindMap({ user: { id: 'x' }, role: 'admin', workspace: { id: 'w1' } } as never, { enrollment: { userId: 'u2', status: 'canceled' }, course: { workspaceId: 'w1' } })).toBe(true);
  });
  it('mindMapFileName', () => {
    expect(mindMapFileName('Atendimento ao Cliente: o Básico!')).toBe('mapa-mental-atendimento-ao-cliente-o-basico.png');
    expect(mindMapFileName('???')).toBe('mapa-mental.png');
  });
});
