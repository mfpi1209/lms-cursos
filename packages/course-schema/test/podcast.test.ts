import { describe, expect, it } from 'vitest';
import {
  CourseDocumentSchema,
  emptyCourseDocument,
  estimatePodcastSeconds,
  isPodcastScriptApproved,
  keepServerPodcastFields,
  podcastAudioState,
  podcastChars,
  podcastScriptHash,
  publishedPodcastOf,
  validatePodcastScript,
  withPodcastApproval,
  type CoursePodcast,
  type PodcastLine,
} from '../src';

const line = (id: string, quem: 'A' | 'B', tipo: PodcastLine['tipo'], aulaId: string | null, texto: string): PodcastLine => ({ id, quem, tipo, aulaId, texto });

/** Roteiro com 1 bloco, 1 exemplo novo e cerca de 1.600 caracteres. */
function script(): PodcastLine[] {
  const lines: PodcastLine[] = [
    line('f1', 'B', 'gancho', null, 'Tá, mas se eu nunca trabalhei, o que eu coloco no currículo?'),
    line('f2', 'A', 'ensinamento', 'aula_1', 'Experiência não é só carteira assinada. Onde você já assumiu responsabilidade?'),
    line('f3', 'B', 'exemplo_novo', 'aula_1', 'Minha prima cuidava da horta do bairro e explicava as tarefas pra quem chegava.'),
  ];
  let i = 4;
  while (podcastChars(lines) < 1600) lines.push(line(`f${i++}`, i % 2 ? 'A' : 'B', 'conversa', null, 'Ó, isso já mostra organização e cuidado com as pessoas, né? Dá pra contar assim mesmo.'));
  return lines;
}

const ctx = { lessonIds: ['aula_1', 'aula_2'], length: 'curto' as const };

describe('podcast: validação determinística', () => {
  it('roteiro dentro das regras não tem problema', () => {
    expect(validatePodcastScript({ blocos: [{ tema: 'Começo', aulaIds: ['aula_1'] }], lines: script() }, ctx)).toEqual([]);
  });

  it('aponta tamanho, fala longa, aula inexistente, ensinamento sem aula, bloco sem exemplo e palavra proibida', () => {
    const lines = [
      line('f1', 'A', 'ensinamento', null, 'Neste episódio a gente fala de currículo.'),
      line('f2', 'B', 'conversa', 'aula_x', 'x'.repeat(240)),
      line('f3', 'A', 'exemplo_novo', 'aula_1', 'Um exemplo.'),
      line('f4', 'B', 'conversa', null, '  '),
    ];
    const tipos = validatePodcastScript({ blocos: [{ tema: 'Começo', aulaIds: ['aula_1'] }, { tema: 'Fim', aulaIds: ['aula_2'] }], lines }, ctx).map((i) => `${i.tipo}:${i.falaId ?? '-'}`);
    expect(tipos).toEqual(['tamanho:-', 'ensinamento_sem_aula:f1', 'palavra_proibida:f1', 'fala_longa:f2', 'aula_inexistente:f2', 'fala_vazia:f4', 'bloco_sem_exemplo:-']);
  });

  it('roteiro longo demais para a duração', () => {
    const lines = script();
    while (podcastChars(lines) < 2000) lines.push(line(`g${lines.length}`, 'A', 'conversa', null, 'Mais uma fala para passar do limite do episódio curto, só para testar.'));
    expect(validatePodcastScript({ blocos: [], lines }, ctx).map((i) => i.tipo)).toContain('tamanho');
    expect(validatePodcastScript({ blocos: [], lines }, { ...ctx, length: 'completo' }).map((i) => i.tipo)).toContain('tamanho');
  });

  it('"podcasting" não conta, "OUVINTES" conta', () => {
    const base = script();
    expect(validatePodcastScript({ blocos: [], lines: [...base, line('z', 'A', 'conversa', null, 'Falando com os OUVINTES')] }, ctx).some((i) => i.tipo === 'palavra_proibida')).toBe(true);
  });

  it('sem blocos da IA, usa os módulos citados nas falas', () => {
    const lines = script().filter((l) => l.tipo !== 'exemplo_novo');
    const issues = validatePodcastScript({ blocos: [], lines }, { ...ctx, modules: [{ title: 'Módulo 1', lessons: [{ id: 'aula_1' }] }, { title: 'Módulo 2', lessons: [{ id: 'aula_2' }] }] });
    expect(issues.filter((i) => i.tipo === 'bloco_sem_exemplo').map((i) => i.trecho)).toEqual(['Módulo 1']);
  });

  it('duração estimada a 15 caracteres por segundo', () => {
    expect(estimatePodcastSeconds(1800)).toBe(120);
  });
});

describe('podcast: aprovação e áudio desatualizado', () => {
  const podcast = (): CoursePodcast => ({ options: { enabled: true, length: 'curto' }, script: { titulo: 'T', blocos: [], lines: script(), warnings: [] } });

  it('aprovar grava a impressão; editar uma fala volta para "a aprovar"; desfazer a edição volta a valer', () => {
    const doc = { extras: { podcast: podcast() } };
    expect(isPodcastScriptApproved(doc.extras.podcast.script)).toBe(false);
    const ok = withPodcastApproval(doc, { userId: 'u1', name: 'Ana' }, '2026-11-22T10:00:00.000Z');
    expect(ok.extras.podcast!.script!.approval).toMatchObject({ by: 'u1', byName: 'Ana', at: '2026-11-22T10:00:00.000Z' });
    expect(isPodcastScriptApproved(ok.extras.podcast!.script)).toBe(true);
    const edited = structuredClone(ok);
    edited.extras.podcast!.script!.lines[0]!.texto = 'Outro texto';
    expect(isPodcastScriptApproved(edited.extras.podcast!.script)).toBe(false);
    // tipo e aula não mudam a impressão (não mudam o áudio)
    const retyped = structuredClone(ok);
    retyped.extras.podcast!.script!.lines[1]!.aulaId = 'aula_2';
    expect(isPodcastScriptApproved(retyped.extras.podcast!.script)).toBe(true);
  });

  it('áudio só chega ao aluno quando bate com o roteiro aprovado e o podcast está ligado', () => {
    const approved = withPodcastApproval({ extras: { podcast: podcast() } }, { userId: 'u1' });
    const p = approved.extras.podcast!;
    const audio = { assetId: 'ast_1', scriptHash: podcastScriptHash(p.script!.lines), durationSeconds: 110, simulated: false, jobId: 'pod_1', recordedAt: 'x', voices: { A: 'va', B: 'vb' }, model: 'eleven_v4', parts: [] };
    const withAudio = { extras: { podcast: { ...p, audio } } };
    expect(podcastAudioState(withAudio.extras.podcast)).toBe('current');
    expect(publishedPodcastOf(withAudio)?.audio.assetId).toBe('ast_1');
    // desligado: nada
    expect(publishedPodcastOf({ extras: { podcast: { ...withAudio.extras.podcast, options: { enabled: false, length: 'curto' as const } } } })).toBeNull();
    // roteiro editado depois da gravação: desatualizado e fora do aluno
    const edited = structuredClone(withAudio);
    edited.extras.podcast.script!.lines[0]!.texto = 'Mudou';
    expect(podcastAudioState(edited.extras.podcast)).toBe('stale');
    expect(publishedPodcastOf(edited)).toBeNull();
    // aprovado de novo, mas com outro texto: continua desatualizado até regravar
    const reapproved = withPodcastApproval(edited, { userId: 'u1' });
    expect(podcastAudioState(reapproved.extras.podcast)).toBe('stale');
  });

  it('o autosave do navegador não muda a aprovação nem o áudio (campos do servidor)', () => {
    const server = withPodcastApproval({ extras: { podcast: podcast() } }, { userId: 'u1' });
    const audio = { assetId: 'ast_1', scriptHash: 'h', durationSeconds: 1, simulated: true, jobId: 'pod_1', recordedAt: 'x', voices: { A: 'a', B: 'b' }, model: 'm', parts: [] };
    const current = { extras: { podcast: { ...server.extras.podcast!, audio } } };
    const forged = structuredClone(current);
    forged.extras.podcast.script!.approval = { hash: 'forjado', at: 'x', by: 'outra' };
    delete (forged.extras.podcast as { audio?: unknown }).audio;
    forged.extras.podcast.script!.lines[0]!.texto = 'Editado no navegador';
    const kept = keepServerPodcastFields(forged, current);
    expect(kept.extras.podcast!.script!.approval).toEqual(current.extras.podcast.script!.approval);
    expect(kept.extras.podcast!.audio).toEqual(audio);
    expect(kept.extras.podcast!.script!.lines[0]!.texto).toBe('Editado no navegador');
    // sem aprovação no servidor: o navegador não cria uma
    const fresh = keepServerPodcastFields(forged, { extras: { podcast: podcast() } });
    expect(fresh.extras.podcast!.script!.approval).toBeUndefined();
    expect(fresh.extras.podcast!.audio).toBeUndefined();
  });

  it('o documento aceita extras.podcast e documentos sem a chave continuam iguais', () => {
    const plain = CourseDocumentSchema.parse(emptyCourseDocument('Curso'));
    expect(plain.extras).toBeUndefined();
    const withPodcast = CourseDocumentSchema.parse({ ...emptyCourseDocument('Curso'), extras: { podcast: { options: { enabled: true } } } });
    expect(withPodcast.extras?.podcast?.options).toEqual({ enabled: true, length: 'curto' });
  });
});
