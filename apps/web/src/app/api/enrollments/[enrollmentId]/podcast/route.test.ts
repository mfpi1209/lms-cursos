import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CourseDocumentSchema, podcastScriptHash, richTextFromPlain, withPodcastApproval, type CourseDocument, type PodcastLine } from '@lms/course-schema';
import { podcastFileName, podcastRecordingPlan, podcastVoicesOf } from '@/server/podcast';

/**
 * GET /api/enrollments/[enrollmentId]/podcast: o MP3 do podcast da versão da matrícula. Viewer, matrícula e storage
 * simulados; a regra de leitura (a mesma do mapa mental) e a regra do áudio publicado (`publishedPodcastOf`) são as
 * de verdade.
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
const lines: PodcastLine[] = [
  { id: 'f1', quem: 'B', tipo: 'gancho', aulaId: null, texto: 'Tá, mas por onde eu começo?' },
  { id: 'f2', quem: 'A', tipo: 'ensinamento', aulaId: 'aula_1', texto: 'Leia o site da empresa antes.' },
  { id: 'f3', quem: 'A', tipo: 'conversa', aulaId: null, texto: 'Simples assim.' },
];
const base = CourseDocumentSchema.parse({
  schemaVersion: 1,
  title: 'Entrevista de Emprego',
  presentation: { voiceProvider: 'elevenlabs', voiceId: 'voz_curso', voiceName: 'Ana' },
  modules: [{ id: 'm1', title: 'Antes', lessons: [{ id: 'aula_1', title: 'Pesquisar a empresa', graph }] }],
  extras: { podcast: { options: { enabled: true, length: 'curto', secondVoice: { voiceId: 'voz_dois', voiceName: 'Gabriel' } }, script: { titulo: 'Conversa', lines } } },
});
const approved = withPodcastApproval(base, { userId: 'usr_autora' });
const audio = { assetId: 'ast_pod', scriptHash: podcastScriptHash(lines), durationSeconds: 5, simulated: false, jobId: 'pod_1', recordedAt: '2026-11-22T10:00:00.000Z', voices: { A: 'voz_curso', B: 'voz_dois' }, model: 'eleven_v4', parts: [] };
const withAudio = (d: CourseDocument): CourseDocument => ({ ...d, extras: { ...d.extras, podcast: { ...d.extras!.podcast!, audio } } });

const BYTES = new Uint8Array(Array.from({ length: 100 }, (_, i) => i));
let doc: CourseDocument = withAudio(approved);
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
    media: { ...actual.media, getAsset: async (_db: unknown, id: string) => (id === 'ast_pod' ? { id, workspaceId: 'wsp_1', mimeType: 'audio/mpeg', storageProvider: 'mem', storageKey: 'k' } : null) },
  };
});
vi.mock('@lms/media', async () => {
  const actual = await vi.importActual<typeof import('@lms/media')>('@lms/media');
  return {
    ...actual,
    getStorage: async () => ({
      provider: 'mem',
      head: async () => ({ sizeBytes: BYTES.length }),
      getStream: (_k: string, r?: { start: number; end: number }) => Readable.from([Buffer.from(r ? BYTES.slice(r.start, r.end + 1) : BYTES)]),
    }),
  };
});

const { GET } = await import('./route');
const call = (query = '', headers: Record<string, string> = {}) => GET(new Request(`http://x/api/enrollments/enr_1/podcast${query}`, { headers }), { params: Promise.resolve({ enrollmentId: 'enr_1' }) });

beforeEach(() => {
  doc = withAudio(approved);
  viewer = { ...viewer, user: { ...viewer.user, id: 'usr_aluna' }, workspace: { ...viewer.workspace, id: 'wsp_1' }, role: 'student' };
  enrollment = { id: 'enr_1', userId: 'usr_aluna', status: 'active' };
});

describe('áudio do podcast para o aluno', () => {
  it('a matrícula ouve (inteiro e por Range) e baixa com o título no nome', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-disposition')).toBe('inline; filename="podcast-entrevista-de-emprego.mp3"');
    expect(new Uint8Array(await res.arrayBuffer()).length).toBe(100);
    const part = await call('', { range: 'bytes=10-19' });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 10-19/100');
    expect(Array.from(new Uint8Array(await part.arrayBuffer()))).toEqual(Array.from(BYTES.slice(10, 20)));
    const dl = await call('?download=1');
    expect(dl.headers.get('content-disposition')).toBe('attachment; filename="podcast-entrevista-de-emprego.mp3"');
  });

  it('outro aluno, matrícula cancelada, inexistente ou equipe de outro workspace: 404; equipe do curso ouve', async () => {
    viewer = { ...viewer, user: { ...viewer.user, id: 'usr_outra' } };
    expect((await call()).status).toBe(404);
    viewer = { ...viewer, user: { ...viewer.user, id: 'usr_aluna' } };
    enrollment = { id: 'enr_1', userId: 'usr_aluna', status: 'canceled' };
    expect((await call()).status).toBe(404);
    enrollment = null;
    expect((await call()).status).toBe(404);
    enrollment = { id: 'enr_1', userId: 'usr_aluna', status: 'active' };
    viewer = { ...viewer, user: { ...viewer.user, id: 'usr_autora' }, role: 'author' };
    expect((await call()).status).toBe(200);
    viewer = { ...viewer, workspace: { ...viewer.workspace, id: 'wsp_2' } };
    expect((await call()).status).toBe(404);
  });

  it('podcast desligado, sem áudio, ou áudio desatualizado (roteiro mudou): 404', async () => {
    doc = { ...doc, extras: { ...doc.extras, podcast: { ...doc.extras!.podcast!, options: { ...doc.extras!.podcast!.options, enabled: false } } } };
    expect((await call()).status).toBe(404);
    doc = approved;
    expect((await call()).status).toBe(404);
    const edited = structuredClone(withAudio(approved));
    edited.extras!.podcast!.script!.lines[0]!.texto = 'Mudou depois da gravação';
    doc = edited;
    expect((await call()).status).toBe(404);
  });
});

describe('plano da gravação (servidor)', () => {
  it('exige podcast ligado, roteiro aprovado e as duas vozes; junta falas seguidas da mesma voz', () => {
    expect(() => podcastRecordingPlan(base)).toThrow(/Aprove o roteiro/);
    const plan = podcastRecordingPlan(approved);
    expect(plan.voices).toEqual({ A: 'voz_curso', B: 'voz_dois' });
    expect(plan.parts).toHaveLength(1);
    expect(plan.parts[0]!.inputs.map((i) => i.falaIds)).toEqual([['f1'], ['f2', 'f3']]);
    expect(plan.totalChars).toBe(lines.reduce((n, l) => n + l.texto.length, 0));
    const noVoice = { ...approved, presentation: { ...approved.presentation, voiceProvider: 'heygen' as const } };
    expect(podcastVoicesOf(noVoice).missing[0]).toMatch(/ElevenLabs/);
    expect(() => podcastRecordingPlan(noVoice)).toThrow(/ElevenLabs/);
    const same = { ...approved, extras: { podcast: { ...approved.extras!.podcast!, options: { ...approved.extras!.podcast!.options, secondVoice: { voiceId: 'voz_curso' } } } } };
    expect(podcastVoicesOf(same).missing.join(' ')).toMatch(/diferente/);
  });

  it('nome do MP3', () => {
    expect(podcastFileName('Atendimento ao Cliente: o Básico!')).toBe('podcast-atendimento-ao-cliente-o-basico.mp3');
    expect(podcastFileName('???')).toBe('podcast.mp3');
  });
});
