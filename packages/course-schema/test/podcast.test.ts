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
    expect(validatePodcastScript({ pergunta: 'Sem experiência, eu tenho chance?', blocos: [{ tema: 'Começo', aulaIds: ['aula_1'] }], lines: script() }, ctx)).toEqual([]);
  });

  it('aponta tamanho, fala longa, aula inexistente, ensinamento sem aula, bloco sem exemplo e palavra proibida', () => {
    const lines = [
      line('f1', 'A', 'ensinamento', null, 'Neste episódio a gente fala de currículo.'),
      line('f2', 'B', 'conversa', 'aula_x', 'x'.repeat(240)),
      line('f3', 'A', 'exemplo_novo', 'aula_1', 'Um exemplo.'),
      line('f4', 'B', 'conversa', null, '  '),
    ];
    const tipos = validatePodcastScript({ pergunta: 'E aí?', blocos: [{ tema: 'Começo', aulaIds: ['aula_1'] }, { tema: 'Fim', aulaIds: ['aula_2'] }], lines }, ctx).map((i) => `${i.tipo}:${i.falaId ?? '-'}`);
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

  it('sem blocos da IA, não exige um exemplo por módulo (o episódio não segue os módulos)', () => {
    const lines = script().filter((l) => l.tipo !== 'exemplo_novo');
    const issues = validatePodcastScript({ pergunta: 'E aí?', blocos: [], lines }, ctx);
    expect(issues.filter((i) => i.tipo === 'bloco_sem_exemplo')).toEqual([]);
  });

  it('não exige todas as aulas nem a ordem do curso', () => {
    const lines = script().map((l) => (l.aulaId ? { ...l, aulaId: 'aula_2' } : l));
    expect(validatePodcastScript({ pergunta: 'E aí?', blocos: [{ tema: 'O caso', aulaIds: ['aula_2'] }], lines }, { ...ctx, lessonIds: ['aula_1', 'aula_2', 'aula_3', 'aula_4'] })).toEqual([]);
  });

  it('avisos de forma: muitas aulas, pingue-pongue, recapitulação e sem pergunta', () => {
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
    const lines: PodcastLine[] = [
      ...ids.map((id, i) => line(`e${i}`, 'A', 'ensinamento', id, `Uma regra que vem da aula ${id} e que a gente explica com calma, sem pressa nenhuma.`)),
      // sete falas curtas alternando: pingue-pongue
      ...Array.from({ length: 7 }, (_, i) => line(`p${i}`, i % 2 ? 'A' : 'B', 'conversa', null, 'Sério? Conta mais.')),
      line('r1', 'A', 'recapitulacao', null, 'Então, recapitulando tudo o que a gente viu até aqui, um passo de cada vez e sem pressa.'),
    ];
    const issues = validatePodcastScript({ blocos: [], lines }, { lessonIds: ids, length: 'curto' });
    const forma = issues.filter((i) => ['muitas_aulas', 'pingue_pongue', 'recapitulacao', 'sem_pergunta'].includes(i.tipo)).map((i) => `${i.tipo}:${i.falaId ?? '-'}`);
    expect(forma).toEqual(['muitas_aulas:-', 'pingue_pongue:p0', 'recapitulacao:r1', 'sem_pergunta:-']);
    expect(issues.find((i) => i.tipo === 'pingue_pongue')?.explicacao).toContain('7 falas curtas');
  });

  it('pingue-pongue só com mais de 6 falas curtas alternando A e B', () => {
    const short = (n: number, alt = true) => Array.from({ length: n }, (_, i) => line(`s${i}`, alt && i % 2 ? 'A' : 'B', 'conversa', null, 'Hum, sei.'));
    const tipos = (lines: PodcastLine[]) => validatePodcastScript({ pergunta: 'E aí?', blocos: [], lines }, ctx).map((i) => i.tipo);
    expect(tipos(short(6))).not.toContain('pingue_pongue');
    expect(tipos(short(7))).toContain('pingue_pongue');
    // a mesma voz seguida quebra a alternância
    expect(tipos(short(7, false))).not.toContain('pingue_pongue');
    // uma fala longa no meio quebra a sequência
    const broken = short(8);
    broken.splice(4, 0, line('longa', 'A', 'conversa', null, 'Uma fala que desenvolve o raciocínio com calma e passa dos oitenta caracteres, de propósito.'));
    expect(tipos(broken)).not.toContain('pingue_pongue');
  });

  it('pergunta em branco conta como sem pergunta', () => {
    expect(validatePodcastScript({ pergunta: '   ', blocos: [], lines: script() }, ctx).map((i) => i.tipo)).toEqual(['sem_pergunta']);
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

  it('roteiro antigo, sem pergunta, continua válido, aprovado e com o áudio atual; a pergunta não muda a impressão', () => {
    const approved = withPodcastApproval({ extras: { podcast: podcast() } }, { userId: 'u1' });
    const p = approved.extras.podcast!;
    const audio = { assetId: 'ast_1', scriptHash: podcastScriptHash(p.script!.lines), durationSeconds: 110, simulated: false, jobId: 'pod_1', recordedAt: 'x', voices: { A: 'va', B: 'vb' }, model: 'eleven_v4', parts: [] };
    const doc = CourseDocumentSchema.parse({ ...emptyCourseDocument('Curso'), extras: { podcast: { ...p, audio } } });
    expect(doc.extras?.podcast?.script?.pergunta).toBeUndefined();
    expect(doc.extras?.podcast?.options.question).toBeUndefined();
    expect(podcastAudioState(doc.extras?.podcast)).toBe('current');
    expect(publishedPodcastOf(doc)?.pergunta).toBeNull();
    // com pergunta (do autor ou da IA): mesma impressão, continua aprovado e atual
    const withQuestion = structuredClone(doc);
    withQuestion.extras!.podcast!.options.question = 'Sem experiência, eu tenho chance?';
    withQuestion.extras!.podcast!.script!.pergunta = 'Sem experiência, eu tenho chance?';
    expect(isPodcastScriptApproved(withQuestion.extras!.podcast!.script)).toBe(true);
    expect(podcastAudioState(withQuestion.extras!.podcast)).toBe('current');
    expect(publishedPodcastOf(withQuestion)?.pergunta).toBe('Sem experiência, eu tenho chance?');
  });

  it('a pergunta do autor tem até 140 caracteres', () => {
    expect(() => CourseDocumentSchema.parse({ ...emptyCourseDocument('Curso'), extras: { podcast: { options: { enabled: true, question: 'x'.repeat(141) } } } })).toThrow();
  });

  it('o documento aceita extras.podcast e documentos sem a chave continuam iguais', () => {
    const plain = CourseDocumentSchema.parse(emptyCourseDocument('Curso'));
    expect(plain.extras).toBeUndefined();
    const withPodcast = CourseDocumentSchema.parse({ ...emptyCourseDocument('Curso'), extras: { podcast: { options: { enabled: true } } } });
    expect(withPodcast.extras?.podcast?.options).toEqual({ enabled: true, length: 'curto' });
  });
});
