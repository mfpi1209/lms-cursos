import { describe, expect, it } from 'vitest';
import { PODCAST_LENGTHS, podcastChars, validatePodcastScript, type PodcastLength } from '@lms/course-schema';
import {
  DEMO_PODCAST_QUESTION,
  FakeLlmAdapter,
  PODCAST_SCRIPT_INSTRUCTIONS_VERSION,
  SYSTEM_PODCAST_CHECK,
  buildPodcastRepairInput,
  buildPodcastScriptInput,
  createTemplateFakeAdapter,
  linesFromOut,
  podcastLessonsFromInput,
  podcastScriptSystem,
  proposePodcastScript,
  templatePodcastScript,
  type PodcastScriptArgs,
  type PodcastScriptOut,
} from '../src';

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

/** Roteiro válido para o modo curto (uma pergunta, um exemplo novo por bloco, sem pingue-pongue, cerca de 1.600 caracteres). */
function goodScript(): PodcastScriptOut {
  const falas: PodcastScriptOut['falas'] = [
    { quem: 'B', tipo: 'gancho', aulaId: null, texto: 'Tá, mas se eu nunca trabalhei, eu já perdi antes de começar?' },
    { quem: 'A', tipo: 'ensinamento', aulaId: 'aula_1', texto: 'Não. Experiência não é só carteira assinada.' },
    { quem: 'B', tipo: 'exemplo_novo', aulaId: 'aula_1', texto: 'Minha prima cuidava da horta do bairro e explicava as tarefas pra quem chegava.' },
    { quem: 'A', tipo: 'ensinamento', aulaId: 'aula_3', texto: 'Na dúvida, procura a vaga no site oficial antes de mandar documento.' },
    { quem: 'B', tipo: 'exemplo_novo', aulaId: 'aula_3', texto: 'Tipo meu vizinho, que quase mandou o RG pra um perfil estranho.' },
  ];
  while (falas.reduce((n, f) => n + f.texto.length, 0) < 1600) falas.push({ quem: falas.length % 2 ? 'A' : 'B', tipo: 'conversa', aulaId: null, texto: 'Ó, faz sentido. Peraí, deixa eu pensar um pouco nisso, porque não é tão simples assim, tá?' });
  return { titulo: 'Primeira vaga', pergunta: 'Sem experiência, eu tenho chance?', blocos: [{ tema: 'Descubra', aulaIds: ['aula_1', 'aula_2'] }, { tema: 'Entrevista', aulaIds: ['aula_3'] }], falas };
}

describe('podcast_script: instruções e entrada', () => {
  it('o tamanho vem da duração escolhida', () => {
    expect(podcastScriptSystem('curto')).toContain(`entre ${PODCAST_LENGTHS.curto.minChars} e ${PODCAST_LENGTHS.curto.maxChars} caracteres`);
    expect(podcastScriptSystem('completo')).toContain(`entre ${PODCAST_LENGTHS.completo.minChars} e ${PODCAST_LENGTHS.completo.maxChars} caracteres`);
    expect(podcastScriptSystem('curto')).toMatch(/Ensinamento|ENSINAMENTO/);
  });

  it('versão nova: um episódio em torno de uma pergunta, sem as regras do formato de curso', () => {
    expect(PODCAST_SCRIPT_INSTRUCTIONS_VERSION).toBe('podcast_script@2026-11-22.2');
    for (const length of ['curto', 'completo'] as PodcastLength[]) {
      const sys = podcastScriptSystem(length);
      expect(sys).not.toContain('na ordem do curso');
      expect(sys).not.toContain('UM ensinamento por aula');
      expect(sys).not.toContain('pergunta como o aluno perguntaria');
      expect(sys).not.toContain('menos de 120 caracteres');
      expect(sys).toContain('UMA pergunta do público');
      expect(sys).toContain('PERGUNTA DO AUTOR');
      expect(sys).toContain('no máximo quatro');
      expect(sys).toContain('Sem recapitulação');
      expect(sys).toContain('até 230 caracteres');
    }
    expect(SYSTEM_PODCAST_CHECK).toContain('recapitulação');
    expect(SYSTEM_PODCAST_CHECK).toContain('história pessoal');
  });

  it('a pergunta do autor entra na entrada, numa linha só; sem ela, a linha não aparece', () => {
    expect(buildPodcastScriptInput(args({ question: '  Sem experiência,\n eu tenho chance?  ' }))).toContain('PERGUNTA DO AUTOR: Sem experiência, eu tenho chance?');
    expect(buildPodcastScriptInput(args())).not.toContain('PERGUNTA DO AUTOR');
    expect(buildPodcastScriptInput(args({ question: '   ' }))).not.toContain('PERGUNTA DO AUTOR');
  });

  it('a entrada leva público, campos do autor e aulas; o modelo de demonstração lê as aulas', () => {
    const input = buildPodcastScriptInput(args({ exampleContexts: 'loja de bairro', avoid: 'futebol' }));
    expect(input).toContain('PÚBLICO');
    expect(input).toContain('loja de bairro');
    expect(input).toContain('futebol');
    expect(podcastLessonsFromInput(input).map((l) => l.id)).toEqual(['aula_1', 'aula_2', 'aula_3']);
  });
});

const manyLessons = Array.from({ length: 13 }, (_, i) => ({
  id: `aula_${i + 1}`,
  moduleTitle: `Módulo ${Math.floor(i / 3) + 1}`,
  title: `Aula ${i + 1}`,
  text: `Primeira ideia da aula ${i + 1}, contada com calma para quem está começando. Segunda ideia da aula ${i + 1}, com um passo prático para fazer em casa. Terceira ideia da aula ${i + 1}, que fecha o assunto sem pressa.`,
}));

describe('podcast_script: modelo de demonstração', () => {
  it('gera, confere e devolve um roteiro dentro do tamanho, sem reparo', async () => {
    const r = await proposePodcastScript({ primary: createTemplateFakeAdapter() }, args());
    expect(r.meta.repairs).toBe(0);
    expect(r.warnings).toEqual([]);
    expect(r.pergunta).toBe(DEMO_PODCAST_QUESTION);
    expect(r.chars).toBeGreaterThanOrEqual(PODCAST_LENGTHS.curto.minChars);
    expect(r.chars).toBeLessThanOrEqual(PODCAST_LENGTHS.curto.maxChars);
    expect(r.lines[0]!.id).toBe('f1');
    expect(r.lines.some((l) => l.tipo === 'exemplo_novo')).toBe(true);
  });

  it('a pergunta do autor vira a pergunta do episódio', async () => {
    const r = await proposePodcastScript({ primary: createTemplateFakeAdapter() }, args({ question: 'Sem experiência, eu tenho chance?' }));
    expect(r.pergunta).toBe('Sem experiência, eu tenho chance?');
    expect(r.lines[0]!.texto).toContain('Sem experiência, eu tenho chance?');
  });

  for (const length of ['curto', 'completo'] as PodcastLength[]) {
    for (const [name, ls] of [['três aulas', lessons], ['treze aulas', manyLessons], ['uma aula', lessons.slice(0, 1)]] as const) {
      it(`formato novo (${length}, ${name}): uma pergunta, quatro blocos, no máximo quatro aulas, sem aviso das regras`, () => {
        const a = args({ length, lessons: [...ls] });
        const out = templatePodcastScript({ task: 'podcast_script', instructionsVersion: 'x', system: podcastScriptSystem(length), input: buildPodcastScriptInput(a), schema: {} as never, schemaName: 'roteiro_podcast' });
        const lines = linesFromOut(out);
        expect(validatePodcastScript({ pergunta: out.pergunta, blocos: out.blocos, lines }, { lessonIds: ls.map((l) => l.id), length })).toEqual([]);
        expect(out.pergunta.trim()).not.toBe('');
        expect(out.blocos.map((b) => b.tema)).toEqual(['A dúvida', 'A virada', 'O caso', 'E amanhã']);
        expect(new Set(lines.map((l) => l.aulaId).filter(Boolean)).size).toBeLessThanOrEqual(4);
        expect(lines.some((l) => l.tipo === 'recapitulacao')).toBe(false);
        expect(lines.at(-1)!.tipo).toBe('fecho');
        // cada bloco tem pelo menos três falas seguidas da mesma pessoa (uma história ou um raciocínio)
        expect(lines.some((l, i) => i >= 2 && lines[i - 1]!.quem === l.quem && lines[i - 2]!.quem === l.quem)).toBe(true);
        expect(lines.filter((l) => l.texto.startsWith('[jumping in]')).length).toBeGreaterThanOrEqual(2);
      });
    }
  }

  it('cada bloco do modelo de demonstração tem uma sequência de três falas da mesma pessoa', () => {
    const a = args({ lessons: manyLessons });
    const req = { task: 'podcast_script', instructionsVersion: 'x', system: podcastScriptSystem('curto'), input: buildPodcastScriptInput(a), schema: {} as never, schemaName: 'roteiro_podcast' };
    const out = templatePodcastScript(req);
    // os blocos aparecem em ordem: a primeira fala de cada um é a do gancho, da virada, do caso e do amanhã
    const starts = [0, out.falas.findIndex((f) => f.texto.startsWith('Vou ser franco')), out.falas.findIndex((f) => f.texto.startsWith('Conheço gente')), out.falas.findIndex((f) => f.texto.startsWith('Então, pra amanhã'))];
    expect(starts.every((x) => x >= 0)).toBe(true);
    starts.forEach((s, i) => {
      const block = out.falas.slice(s, starts[i + 1] ?? out.falas.length);
      expect(block.some((f, j) => j >= 2 && block[j - 1]!.quem === f.quem && block[j - 2]!.quem === f.quem)).toBe(true);
    });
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
    expect(repairInputs[0]).toContain('corte aulas');
    expect(repairInputs[0]).toContain('Mantenha a pergunta do episódio (campo `pergunta`) e não acrescente recapitulação.');
    expect(repairInputs[0]).toContain('Pergunta atual: Sem experiência, eu tenho chance?');
    expect(repairInputs[0]).not.toContain('UM ensinamento por aula');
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

  it('roteiro curto demais: o reparo pede para desenvolver o caso e a discordância', () => {
    const short = goodScript();
    short.falas = short.falas.slice(0, 5);
    const input = buildPodcastRepairInput(args(), short, [], []);
    expect(input).toContain('Desenvolva mais o caso e a discordância entre os dois');
  });

  it('pergunta vazia vira o aviso sem_pergunta; a do autor tem prioridade sobre a da IA', async () => {
    const empty = { ...goodScript(), pergunta: '' };
    const r = await proposePodcastScript({ primary: new FakeLlmAdapter({ podcast_script: empty, podcast_script_check: { problemas: [] }, podcast_script_repair: empty }) }, args(), { maxRepairs: 1 });
    expect(r.warnings.map((w) => w.tipo)).toEqual(['sem_pergunta']);
    expect(r.pergunta).toBe('');
    const authored = await proposePodcastScript({ primary: new FakeLlmAdapter({ podcast_script: empty, podcast_script_check: { problemas: [] } }) }, args({ question: 'Eu tenho chance?' }));
    expect(authored.meta.repairs).toBe(0);
    expect(authored.pergunta).toBe('Eu tenho chance?');
  });

  it('roteiro sem falas falha', async () => {
    const fake = new FakeLlmAdapter({ podcast_script: { titulo: 'x', pergunta: 'x', blocos: [], falas: [] } });
    await expect(proposePodcastScript({ primary: fake }, args())).rejects.toThrow(/sem falas/);
  });
});
