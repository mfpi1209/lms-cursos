import { describe, expect, it } from 'vitest';
import { FakeLlmAdapter, buildMindMapInput, createTemplateFakeAdapter, demoIdeasFromText, ideaGroundedIn, mindMapLessonsFromInput, proposeMindMapIdeas, sanitizeMindMapIdeas, validateMindMapIdeas, type MindMapLessonInput } from '../src';

const lessons: MindMapLessonInput[] = [
  { lessonId: 'aula_1', title: 'Pesquisar a empresa', moduleTitle: 'Antes', text: 'Antes da entrevista, leia o site da empresa. Veja as vagas abertas e o que a empresa faz. Anote duas perguntas para fazer no fim.' },
  { lessonId: 'aula_2', title: 'Falar de você', moduleTitle: 'Durante', text: 'Conte uma história curta sobre um desafio que você resolveu.\n\nO que você levou:\n- Fale do resultado.\n- Treine em voz alta antes.' },
];

describe('mind_map: entrada e modelo de demonstração', () => {
  it('a entrada leva as aulas num bloco JSON que o modelo de demonstração lê', () => {
    const input = buildMindMapInput({ title: 'Entrevista', lessons });
    expect(mindMapLessonsFromInput(input).map((l) => l.lessonId)).toEqual(['aula_1', 'aula_2']);
  });

  it('as ideias de demonstração são as primeiras frases curtas, sem repetir o título', () => {
    expect(demoIdeasFromText(lessons[0]!.text, lessons[0]!.title)).toEqual(['Antes da entrevista, leia o site da empresa', 'Veja as vagas abertas e o que a empresa faz', 'Anote duas perguntas para fazer no fim']);
    const long = demoIdeasFromText('Esta é uma frase muito longa que passa com folga do limite de sessenta caracteres do mapa. Outra frase.');
    expect(long[0]!.length).toBeLessThanOrEqual(60);
    expect(long[0]!.endsWith(' ')).toBe(false);
  });

  it('o modelo de demonstração passa na validação sem reparo', async () => {
    const r = await proposeMindMapIdeas({ primary: createTemplateFakeAdapter() }, { title: 'Entrevista', lessons });
    expect(r.meta.repairs).toBe(0);
    expect(r.issues).toEqual([]);
    expect(r.lessons.map((l) => l.lessonId)).toEqual(['aula_1', 'aula_2']);
    for (const l of r.lessons) {
      expect(l.ideas.length).toBeGreaterThanOrEqual(2);
      expect(l.ideas.length).toBeLessThanOrEqual(5);
      expect(l.ideas.every((i) => i.length <= 60)).toBe(true);
    }
  });
});

describe('mind_map: validação', () => {
  it('aponta aula desconhecida, aula faltando, poucas ideias, repetição, tamanho e ideia inventada', () => {
    const issues = validateMindMapIdeas(
      {
        lessons: [
          { lessonId: 'aula_x', ideas: ['a', 'b'] },
          { lessonId: 'aula_1', ideas: ['Leia o site da empresa', 'leia o site da empresa.', `Veja as vagas abertas ${'e '.repeat(30)}`, 'Negocie o salário com firmeza'] },
        ],
      },
      lessons,
    );
    const codes = issues.map((i) => i.code).sort();
    expect(codes).toEqual(['DUPLICATE_IDEA', 'IDEA_TOO_LONG', 'MISSING_LESSON', 'NOT_FROM_TEXT', 'UNKNOWN_LESSON']);
    expect(validateMindMapIdeas({ lessons: [{ lessonId: 'aula_1', ideas: ['Leia o site'] }, { lessonId: 'aula_2', ideas: ['1', '2', '3', '4', '5', '6'] }] }, lessons).map((i) => i.code)).toContain('TOO_FEW_IDEAS');
  });

  it('ideia com as palavras da aula (mesmo flexionadas) conta como tirada do texto', () => {
    expect(ideaGroundedIn('Treinar em voz alta', lessons[1]!.text)).toBe(true);
    expect(ideaGroundedIn('Pedir aumento ao chefe', lessons[1]!.text)).toBe(false);
  });

  it('o saneamento fica só com o que passa e descarta a aula com menos de 2 ideias boas', () => {
    const kept = sanitizeMindMapIdeas({ lessons: [{ lessonId: 'aula_2', ideas: ['Fale do resultado', 'Pedir aumento ao chefe', 'Treine em voz alta antes'] }, { lessonId: 'aula_1', ideas: ['Leia o site da empresa', 'Negocie o salário'] }, { lessonId: 'aula_x', ideas: ['a', 'b'] }] }, lessons);
    expect(kept).toEqual([{ lessonId: 'aula_2', ideas: ['Fale do resultado', 'Treine em voz alta antes'] }]);
  });
});

describe('mind_map: reparo', () => {
  it('problemas voltam ao modelo como mind_map_repair; o que sobra é descartado', async () => {
    let calls = 0;
    const fake = new FakeLlmAdapter({
      mind_map: () => {
        calls++;
        return { lessons: [{ lessonId: 'aula_1', ideas: ['Negocie o salário'] }] };
      },
      mind_map_repair: (req: { input: string }) => {
        calls++;
        expect(req.input).toContain('MISSING_LESSON');
        return { lessons: [{ lessonId: 'aula_1', ideas: ['Leia o site da empresa', 'Veja as vagas abertas'] }, { lessonId: 'aula_2', ideas: ['Fale do resultado', 'Inventada sobre bolsa de valores'] }] };
      },
    });
    const r = await proposeMindMapIdeas({ primary: fake }, { title: 'Entrevista', lessons }, { maxRepairs: 1 });
    expect(calls).toBe(2);
    expect(r.meta.repairs).toBe(1);
    expect(r.lessons).toEqual([{ lessonId: 'aula_1', ideas: ['Leia o site da empresa', 'Veja as vagas abertas'] }]);
    expect(r.skippedLessonIds).toEqual(['aula_2']);
    expect(r.issues.map((i) => i.code)).toEqual(['NOT_FROM_TEXT']);
  });

  it('sem nenhuma aula aproveitável, falha', async () => {
    const fake = new FakeLlmAdapter({ mind_map: { lessons: [] }, mind_map_repair: { lessons: [] } });
    await expect(proposeMindMapIdeas({ primary: fake }, { title: 'Entrevista', lessons })).rejects.toThrow(/não passou na validação/);
  });
});
