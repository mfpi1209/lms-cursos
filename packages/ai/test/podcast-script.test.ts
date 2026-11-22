import { describe, expect, it } from 'vitest';
import { PODCAST_LENGTHS, podcastChars } from '@lms/course-schema';
import { FakeLlmAdapter, buildPodcastScriptInput, createTemplateFakeAdapter, podcastLessonsFromInput, podcastScriptSystem, proposePodcastScript, type PodcastScriptArgs, type PodcastScriptOut } from '../src';

const lessons = [
  { id: 'aula_1', moduleTitle: 'Descubra o que você tem', title: 'Experiência que conta', text: 'Experiência não é só carteira assinada. Pense em onde você já assumiu responsabilidade. Ajudar em casa, na escola ou no bairro conta quando mostra o que você fazia.' },
  { id: 'aula_2', moduleTitle: 'Descubra o que você tem', title: 'Seus pontos fortes', text: 'Liste o que as pessoas pedem para você fazer. Isso mostra um ponto forte. Escolha dois para contar na entrevista.' },
  { id: 'aula_3', moduleTitle: 'Arrase na entrevista', title: 'Chegue preparado', text: 'Na dúvida, procure a vaga no site oficial antes de enviar documentos. Leia a vaga com calma e anote duas perguntas.' },
];

const args = (over: Partial<PodcastScriptArgs> = {}): PodcastScriptArgs => ({
  title: 'Minha primeira vaga',
  length: 'curto',
  objectives: ['Reconhecer experiências que contam'],
  audience: ['Ana Clara: tímida, busca vaga de Jovem Aprendiz'],
  lessons,
  ...over,
});

/** Roteiro válido para o modo curto (um exemplo novo por bloco, cerca de 1.600 caracteres). */
function goodScript(): PodcastScriptOut {
  const falas: PodcastScriptOut['falas'] = [
    { quem: 'B', tipo: 'gancho', aulaId: null, texto: 'Tá, mas se eu nunca trabalhei, eu já perdi antes de começar?' },
    { quem: 'A', tipo: 'ensinamento', aulaId: 'aula_1', texto: 'Não. Experiência não é só carteira assinada.' },
    { quem: 'B', tipo: 'exemplo_novo', aulaId: 'aula_1', texto: 'Minha prima cuidava da horta do bairro e explicava as tarefas pra quem chegava.' },
    { quem: 'A', tipo: 'ensinamento', aulaId: 'aula_3', texto: 'Na dúvida, procura a vaga no site oficial antes de mandar documento.' },
    { quem: 'B', tipo: 'exemplo_novo', aulaId: 'aula_3', texto: 'Tipo meu vizinho, que quase mandou o RG pra um perfil estranho.' },
  ];
  while (falas.reduce((n, f) => n + f.texto.length, 0) < 1600) falas.push({ quem: falas.length % 2 ? 'A' : 'B', tipo: 'conversa', aulaId: null, texto: 'Ó, faz sentido. Peraí, deixa eu pensar um pouco nisso, tá?' });
  return { titulo: 'Primeira vaga', blocos: [{ tema: 'Descubra', aulaIds: ['aula_1', 'aula_2'] }, { tema: 'Entrevista', aulaIds: ['aula_3'] }], falas };
}

describe('podcast_script: instruções e entrada', () => {
  it('o tamanho vem da duração escolhida', () => {
    expect(podcastScriptSystem('curto')).toContain(`entre ${PODCAST_LENGTHS.curto.minChars} e ${PODCAST_LENGTHS.curto.maxChars} caracteres`);
    expect(podcastScriptSystem('completo')).toContain(`entre ${PODCAST_LENGTHS.completo.minChars} e ${PODCAST_LENGTHS.completo.maxChars} caracteres`);
    expect(podcastScriptSystem('curto')).toMatch(/Ensinamento|ENSINAMENTO/);
  });

  it('a entrada leva público, campos do autor e aulas; o modelo de demonstração lê as aulas', () => {
    const input = buildPodcastScriptInput(args({ exampleContexts: 'loja de bairro', avoid: 'futebol' }));
    expect(input).toContain('PÚBLICO');
    expect(input).toContain('loja de bairro');
    expect(input).toContain('futebol');
    expect(podcastLessonsFromInput(input).map((l) => l.id)).toEqual(['aula_1', 'aula_2', 'aula_3']);
  });
});

describe('podcast_script: modelo de demonstração', () => {
  it('gera, confere e devolve um roteiro dentro do tamanho, sem reparo', async () => {
    const r = await proposePodcastScript({ primary: createTemplateFakeAdapter() }, args());
    expect(r.meta.repairs).toBe(0);
    expect(r.warnings).toEqual([]);
    expect(r.chars).toBeGreaterThanOrEqual(PODCAST_LENGTHS.curto.minChars);
    expect(r.chars).toBeLessThanOrEqual(PODCAST_LENGTHS.curto.maxChars);
    expect(r.lines[0]!.id).toBe('f1');
    expect(r.lines.some((l) => l.tipo === 'exemplo_novo')).toBe(true);
  });
});

describe('podcast_script: conferência e reparo', () => {
  it('apontamentos da conferência e regras do código voltam ao modelo; até 2 reparos; o que sobra vira aviso', async () => {
    const long = goodScript();
    long.falas.push({ quem: 'A', tipo: 'conversa', aulaId: null, texto: 'Neste episódio a gente falou muito.' });
    while (long.falas.reduce((n, f) => n + f.texto.length, 0) < 2500) long.falas.push({ quem: 'B', tipo: 'conversa', aulaId: null, texto: 'Mais uma fala comprida para estourar o tamanho do roteiro curto.' });
    const repairInputs: string[] = [];
    let checks = 0;
    const fake = new FakeLlmAdapter({
      podcast_script: long,
      podcast_script_check: () => {
        checks++;
        return { problemas: checks < 3 ? [{ indiceFala: 3, tipo: 'afirmacao_sem_origem', trecho: 'site oficial', explicacao: 'a aula diz "na dúvida"' }] : [{ indiceFala: 2, tipo: 'fato_novo_no_exemplo', trecho: 'RG', explicacao: 'documento citado' }] };
      },
      podcast_script_repair: (req: { input: string }) => {
        repairInputs.push(req.input);
        return goodScript();
      },
    });
    const r = await proposePodcastScript({ primary: fake }, args());
    expect(r.meta.repairs).toBe(2);
    expect(repairInputs[0]).toMatch(/TAMANHO: o roteiro atual tem \d+ caracteres; entregue entre 1500 e 1900/);
    expect(repairInputs[0]).toContain('fala 3 (afirmacao_sem_origem)');
    expect(repairInputs[0]).toContain('palavra_proibida');
    // sobrou um apontamento da conferência: vira aviso ligado à fala certa
    expect(r.warnings).toEqual([{ falaId: 'f3', tipo: 'fato_novo_no_exemplo', trecho: 'RG', explicacao: 'documento citado', origem: 'conferencia' }]);
    expect(podcastChars(r.lines)).toBeLessThanOrEqual(1900);
  });

  it('roteiro limpo na primeira conferência não é reparado', async () => {
    const fake = new FakeLlmAdapter({ podcast_script: goodScript(), podcast_script_check: { problemas: [] } });
    const r = await proposePodcastScript({ primary: fake }, args());
    expect(r.meta.repairs).toBe(0);
    expect(fake.calls.map((c) => c.task)).toEqual(['podcast_script', 'podcast_script_check']);
    expect(r.blocos.map((b) => b.aulaIds)).toEqual([['aula_1', 'aula_2'], ['aula_3']]);
  });

  it('aulaId inexistente vira aviso de regra quando os reparos acabam', async () => {
    const bad = goodScript();
    bad.falas[1]!.aulaId = 'aula_x';
    const fake = new FakeLlmAdapter({ podcast_script: bad, podcast_script_check: { problemas: [] }, podcast_script_repair: bad });
    const r = await proposePodcastScript({ primary: fake }, args(), { maxRepairs: 1 });
    expect(r.meta.repairs).toBe(1);
    expect(r.warnings.map((w) => `${w.tipo}:${w.falaId}:${w.origem}`)).toEqual(['aula_inexistente:f2:regra']);
  });

  it('roteiro sem falas falha', async () => {
    const fake = new FakeLlmAdapter({ podcast_script: { titulo: 'x', blocos: [], falas: [] } });
    await expect(proposePodcastScript({ primary: fake }, args())).rejects.toThrow(/sem falas/);
  });
});
