import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainError } from '@lms/db';

/**
 * GET/PUT /api/enrollments/[enrollmentId]/video-reactions: o "joinha" do aluno nos vídeos.
 * Viewer, dono da matrícula e repositório simulados (as regras de aula, cena com vídeo, matrícula cancelada e
 * unicidade estão em packages/db/test/video-reactions.test.ts, contra o banco).
 */
let userId = 'usr_aluna';
let ownerId = 'usr_aluna';
const saved: Array<Record<string, unknown>> = [];

vi.mock('@/server/viewer', async () => {
  const actual = await vi.importActual<typeof import('@/server/viewer')>('@/server/viewer');
  return { ...actual, requireViewer: async () => ({ user: { id: userId, name: 'Aluna', email: 'aluna@x.test' }, workspace: { id: 'wsp_1', name: 'Demo', slug: 'demo', branding: {} }, role: 'student' as const }) };
});
vi.mock('@/server/learner', async () => {
  const viewer = await vi.importActual<typeof import('@/server/viewer')>('@/server/viewer');
  return {
    requireOwnEnrollment: async (v: { user: { id: string } }) => {
      if (v.user.id !== ownerId) throw new viewer.HttpError(404, 'Matrícula não encontrada');
      return {};
    },
  };
});
vi.mock('@lms/db', async () => {
  const actual = await vi.importActual<typeof import('@lms/db')>('@lms/db');
  return {
    ...actual,
    getDb: () => ({}),
    videoReactions: {
      ...actual.videoReactions,
      listOwnReactions: async () => [{ lessonId: 'aula_1', nodeId: 'cena_video', value: 'up' }],
      setReaction: async (_db: unknown, input: Record<string, unknown>) => {
        // a cena "texto" não tem vídeo na versão da matrícula (a regra real está no repositório)
        if (input.nodeId === 'texto') throw new actual.DomainError('VALIDATION', 'Esta cena não tem vídeo');
        saved.push(input);
        return { lessonId: input.lessonId, nodeId: input.nodeId, value: input.value };
      },
    },
  };
});

const put = async (body: unknown, enrollmentId = 'enr_1') => {
  const { PUT } = await import('./route');
  const res = await PUT(new Request('http://test/api/x', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), { params: Promise.resolve({ enrollmentId }) });
  return { status: res.status, json: (await res.json()) as { reaction?: Record<string, unknown>; error?: { code: string; message: string } } };
};
const get = async (enrollmentId = 'enr_1') => {
  const { GET } = await import('./route');
  const res = await GET(new Request('http://test/api/x'), { params: Promise.resolve({ enrollmentId }) });
  return { status: res.status, json: (await res.json()) as { reactions?: unknown[]; error?: { code: string } } };
};

beforeEach(async () => {
  userId = 'usr_aluna';
  ownerId = 'usr_aluna';
  saved.length = 0;
  (await import('@/server/video-reactions')).resetVideoReactionLimiter();
});

describe('GET /api/enrollments/[enrollmentId]/video-reactions', () => {
  it('devolve só as marcações do próprio aluno', async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.json.reactions).toEqual([{ lessonId: 'aula_1', nodeId: 'cena_video', value: 'up' }]);
  });

  it('matrícula de outro aluno: 404', async () => {
    userId = 'usr_outra';
    expect((await get()).status).toBe(404);
  });
});

describe('PUT /api/enrollments/[enrollmentId]/video-reactions', () => {
  it('grava, troca e desmarca a opinião do dono da matrícula', async () => {
    const a = await put({ lessonId: 'aula_1', nodeId: 'cena_video', value: 'up' });
    expect(a.status).toBe(200);
    expect(a.json.reaction).toEqual({ lessonId: 'aula_1', nodeId: 'cena_video', value: 'up' });
    await put({ lessonId: 'aula_1', nodeId: 'cena_video', value: 'down' });
    const c = await put({ lessonId: 'aula_1', nodeId: 'cena_video', value: null });
    expect(c.json.reaction).toEqual({ lessonId: 'aula_1', nodeId: 'cena_video', value: null });
    expect(saved.map((x) => x.value)).toEqual(['up', 'down', null]);
    expect(saved[0]).toEqual({ enrollmentId: 'enr_1', userId: 'usr_aluna', lessonId: 'aula_1', nodeId: 'cena_video', value: 'up' });
  });

  it('matrícula de outro aluno: 404 e nada é gravado', async () => {
    userId = 'usr_outra';
    const r = await put({ lessonId: 'aula_1', nodeId: 'cena_video', value: 'up' });
    expect(r.status).toBe(404);
    expect(saved).toHaveLength(0);
  });

  it('cena sem vídeo: 422 com o código do domínio', async () => {
    const r = await put({ lessonId: 'aula_1', nodeId: 'texto', value: 'up' });
    expect(r.status).toBe(422);
    expect(r.json.error?.code).toBe('VALIDATION');
    expect(saved).toHaveLength(0);
  });

  it('valor inválido ou campos faltando: 422 sem gravar', async () => {
    expect((await put({ lessonId: 'aula_1', nodeId: 'cena_video', value: 'adorei' })).status).toBe(422);
    expect((await put({ lessonId: 'aula_1', nodeId: 'cena_video' })).status).toBe(422);
    expect((await put({ nodeId: 'cena_video', value: 'up' })).status).toBe(422);
    expect(saved).toHaveLength(0);
  });

  it('limite contra abuso: passou de 60 por minuto, 429', async () => {
    for (let i = 0; i < 60; i++) await put({ lessonId: 'aula_1', nodeId: 'cena_video', value: i % 2 ? 'up' : 'down' });
    const r = await put({ lessonId: 'aula_1', nodeId: 'cena_video', value: 'up' });
    expect(r.status).toBe(429);
    expect(r.json.error?.code).toBe('RATE_LIMITED');
  });

  it('erro do domínio (matrícula cancelada) chega com o código', async () => {
    const { videoReactions } = await import('@lms/db');
    const spy = vi.spyOn(videoReactions, 'setReaction').mockRejectedValueOnce(new DomainError('FORBIDDEN', 'Esta matrícula foi cancelada.'));
    const r = await put({ lessonId: 'aula_1', nodeId: 'cena_video', value: 'up' });
    expect(r.status).toBe(403);
    spy.mockRestore();
  });
});
