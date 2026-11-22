import { describe, expect, it } from 'vitest';
import { CourseDocumentSchema, emptyCourseDocument, withPodcastApproval, type CourseDocument } from '@lms/course-schema';
import { narrowRebase } from './graph-ops';

/** Rebase estreito do autosave: o áudio e a aprovação do podcast (gravados só pelo servidor) contam como mídia. */
function doc(): CourseDocument {
  return CourseDocumentSchema.parse({
    ...emptyCourseDocument('Curso'),
    extras: { podcast: { options: { enabled: true }, script: { lines: [{ id: 'f1', quem: 'A', tipo: 'conversa', aulaId: null, texto: 'Oi' }] } } },
  });
}
const audio = { assetId: 'ast_1', scriptHash: 'h', durationSeconds: 3, simulated: false, jobId: 'pod_1', recordedAt: 'x', voices: { A: 'a', B: 'b' }, model: 'eleven_v4', parts: [] };

describe('narrowRebase com o podcast', () => {
  it('o worker gravou o áudio e alguém aprovou: o autosave traz os dois e mantém a edição local', () => {
    const base = doc();
    const server = withPodcastApproval({ ...base, extras: { podcast: { ...base.extras!.podcast!, audio } } }, { userId: 'u1' });
    const local = { ...base, title: 'Curso editado' };
    const merged = narrowRebase(local, base, server)!;
    expect(merged).not.toBeNull();
    expect(merged.title).toBe('Curso editado');
    expect(merged.extras?.podcast?.audio).toEqual(audio);
    expect(merged.extras?.podcast?.script?.approval).toEqual(server.extras!.podcast!.script!.approval);
  });

  it('mudança real no roteiro do servidor continua sendo conflito', () => {
    const base = doc();
    const server = structuredClone(base);
    server.extras!.podcast!.script!.lines[0]!.texto = 'Mudou no servidor';
    expect(narrowRebase(base, base, server)).toBeNull();
  });
});
