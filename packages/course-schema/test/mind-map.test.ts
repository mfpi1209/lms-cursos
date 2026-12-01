import { describe, expect, it } from 'vitest';
import { CourseDocumentSchema, emptyCourseDocument, type CourseDocument } from '../src/course';
import { richTextFromPlain as p } from '../src/richtext';
import {
  MIND_MAP_MAX_NODES,
  MindMapSchema,
  buildMindMapSkeleton,
  countMindMapNodes,
  hasMindMapIdeas,
  lessonPlainText,
  mergeMindMapIdeas,
  mindMapOf,
  mindMapOutline,
  spokenTextOfNode,
  withMindMapIdeas,
  type MindMapNode,
} from '../src/mind-map';
import { linearGraph } from './helpers';

function doc(): CourseDocument {
  const base = emptyCourseDocument('Entrevista de emprego');
  return CourseDocumentSchema.parse({
    ...base,
    modules: [
      { id: 'mod_1', title: 'Antes da entrevista', lessons: [{ id: 'aula_1', title: 'Pesquisar a empresa', graph: linearGraph() }, { id: 'aula_2', title: 'Preparar respostas', graph: linearGraph() }] },
      { id: 'mod_vazio', title: 'Sem aulas', lessons: [] },
      { id: 'mod_2', title: 'Na entrevista', lessons: [{ id: 'aula_3', title: 'Falar de você', graph: linearGraph() }] },
    ],
  });
}

describe('mapa mental: esqueleto', () => {
  it('raiz = título, nível 1 = módulos com aulas, nível 2 = aulas com lessonId', () => {
    const m = buildMindMapSkeleton(doc());
    expect(m.label).toBe('Entrevista de emprego');
    expect(m.children.map((c) => c.label)).toEqual(['Antes da entrevista', 'Na entrevista']);
    expect(m.children[0]!.children.map((c) => [c.label, c.lessonId])).toEqual([
      ['Pesquisar a empresa', 'aula_1'],
      ['Preparar respostas', 'aula_2'],
    ]);
    expect(MindMapSchema.safeParse(m).success).toBe(true);
  });

  it('documento sem ideias guardadas: mindMapOf devolve o esqueleto', () => {
    const d = doc();
    expect(hasMindMapIdeas(d)).toBe(false);
    expect(mindMapOf(d)).toEqual(buildMindMapSkeleton(d));
  });
});

describe('mapa mental: ideias-chave', () => {
  it('pendura as ideias nas aulas, sem repetir, até 5 e até 60 caracteres', () => {
    const m = mergeMindMapIdeas(buildMindMapSkeleton(doc()), {
      aula_1: ['Ler o site da empresa', 'ler o site  da empresa', 'x'.repeat(61), 'Ver as vagas abertas'],
      aula_3: ['a', 'b', 'c', 'd', 'e', 'f'],
      aula_que_saiu: ['Ignorada'],
    });
    const a1 = m.children[0]!.children[0]!;
    expect(a1.children.map((c) => c.label)).toEqual(['Ler o site da empresa', 'Ver as vagas abertas']);
    expect(a1.children.every((c) => c.lessonId === 'aula_1')).toBe(true);
    expect(m.children[1]!.children[0]!.children).toHaveLength(5);
    expect(m.children[0]!.children[1]!.children).toEqual([]);
    expect(MindMapSchema.safeParse(m).success).toBe(true);
  });

  it('withMindMapIdeas grava em extras.mindMap e mindMapOf usa o que está guardado', () => {
    const d = withMindMapIdeas(doc(), [{ lessonId: 'aula_2', ideas: ['Contar uma história curta', 'Treinar em voz alta'] }, { lessonId: 'nao_existe', ideas: ['x', 'y'] }], '2026-11-22T10:00:00.000Z');
    expect(d.extras?.mindMap).toEqual({ lessons: [{ lessonId: 'aula_2', ideas: ['Contar uma história curta', 'Treinar em voz alta'] }], updatedAt: '2026-11-22T10:00:00.000Z' });
    // o documento continua válido e as ideias sobrevivem à validação
    const parsed = CourseDocumentSchema.parse(d);
    expect(mindMapOf(parsed).children[0]!.children[1]!.children.map((c) => c.label)).toEqual(['Contar uma história curta', 'Treinar em voz alta']);
    // renomear a aula não deixa o mapa velho: a árvore é montada de novo
    parsed.modules[0]!.lessons[1]!.title = 'Respostas prontas';
    expect(mindMapOf(parsed).children[0]!.children[1]!.label).toBe('Respostas prontas');
  });

  it('documento antigo (sem extras) continua idêntico ao validar: nada de chave nova', () => {
    const d = doc();
    const again = CourseDocumentSchema.parse(JSON.parse(JSON.stringify(d)));
    expect('extras' in again).toBe(false);
    expect(JSON.stringify(again)).toBe(JSON.stringify(d));
  });

  it('ideias inválidas no documento são recusadas pelo esquema', () => {
    const bad = { ...doc(), extras: { mindMap: { lessons: [{ lessonId: 'aula_1', ideas: ['x'.repeat(61)] }] } } };
    expect(CourseDocumentSchema.safeParse(bad).success).toBe(false);
  });
});

describe('mapa mental: limites', () => {
  it('recusa mais de 4 níveis', () => {
    const deep: MindMapNode = { id: '1', label: 'a', children: [{ id: '2', label: 'b', children: [{ id: '3', label: 'c', children: [{ id: '4', label: 'd', children: [{ id: '5', label: 'e', children: [] }] }] }] }] };
    expect(MindMapSchema.safeParse(deep).success).toBe(false);
  });

  it('para no limite de nós ao pendurar ideias', () => {
    const d = emptyCourseDocument('Grande');
    const modules = Array.from({ length: 30 }, (_, mi) => ({ id: `m${mi}`, title: `M${mi}`, description: '', lessons: Array.from({ length: 50 }, (_, li) => ({ id: `a${mi}_${li}`, title: `A${li}` }) as never) }));
    const sk = buildMindMapSkeleton({ title: d.title, modules: modules as never });
    const ideas = Object.fromEntries(modules.flatMap((m) => m.lessons.map((l: { id: string }) => [l.id, ['um', 'dois', 'três', 'quatro', 'cinco']])));
    const m = mergeMindMapIdeas(sk, ideas);
    expect(countMindMapNodes(m)).toBe(MIND_MAP_MAX_NODES);
    expect(MindMapSchema.safeParse(m).success).toBe(true);
  });
});

describe('mapa mental: lista de tópicos e texto da aula', () => {
  it('mindMapOutline indenta dois espaços por nível', () => {
    const d = withMindMapIdeas(doc(), [{ lessonId: 'aula_1', ideas: ['Ler o site', 'Ver as vagas'] }]);
    expect(mindMapOutline(mindMapOf(d)).split('\n').slice(0, 5)).toEqual([
      '- Entrevista de emprego',
      '  - Antes da entrevista',
      '    - Pesquisar a empresa',
      '      - Ler o site',
      '      - Ver as vagas',
    ]);
  });

  it('lessonPlainText junta a fala das cenas e o resumo final, na ordem', () => {
    const g = linearGraph();
    (g.nodes[0] as { narration?: string }).narration = 'Narração da abertura.';
    const text = lessonPlainText({ graph: g });
    expect(text.split('\n\n')).toEqual(['Narração da abertura.', 'Escolha', 'ca', 'cb', 'fim']);
    expect(spokenTextOfNode({ type: 'content', body: p('Corpo') })).toBe('Corpo');
    expect(spokenTextOfNode({ type: 'reflection' })).toBe('');
  });
});
