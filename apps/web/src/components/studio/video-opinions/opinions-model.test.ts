import { describe, expect, it } from 'vitest';
import { CourseDocumentSchema, richTextFromPlain } from '@lms/course-schema';
import { liveVideoScenes, sceneLabelOf, sortOpinionRows, summarizeVideoOpinions } from './opinions-model';

const video = (assetId: string, sceneHash: string) => ({ assetId, kind: 'video', generatedFrom: { jobId: `job_${assetId}`, sceneHash, provider: 'heygen' } });
const doc = CourseDocumentSchema.parse({
  schemaVersion: 1,
  title: 'Curso',
  modules: [
    {
      id: 'm1',
      title: 'Módulo',
      lessons: [
        {
          id: 'a1',
          title: 'Primeira aula',
          graph: {
            schemaVersion: 1,
            startNodeId: 'v1',
            nodes: [
              { id: 'v1', type: 'content', title: 'Abertura', body: richTextFromPlain('Oi'), media: video('x1', 'h1') },
              { id: 'v2', type: 'scenario', body: richTextFromPlain('Texto da cena'), narration: 'Hoje você vai aprender a atender o cliente com calma.', media: video('x2', 'h2') },
              { id: 'txt', type: 'content', body: richTextFromPlain('Só texto') },
              { id: 'fim', type: 'end', summary: richTextFromPlain('Fim') },
            ],
            edges: [{ id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'txt' }, { id: 'e3', from: 'txt', to: 'fim' }],
          },
        },
        {
          id: 'a2',
          title: 'Segunda aula',
          graph: {
            schemaVersion: 1,
            startNodeId: 'w1',
            nodes: [{ id: 'w1', type: 'content', title: 'Cena da segunda', body: richTextFromPlain('Oi'), media: video('x3', 'h3') }, { id: 'fim2', type: 'end', summary: richTextFromPlain('Fim') }],
            edges: [{ id: 'f1', from: 'w1', to: 'fim2' }],
          },
        },
      ],
    },
  ],
});

describe('opiniões sobre os vídeos (painel do estúdio)', () => {
  it('sem opiniões: estado vazio, sem totais nem linhas', () => {
    const r = summarizeVideoOpinions({ scenes: [], reactors: 0, removedReactors: 0 }, doc);
    expect(r).toMatchObject({ empty: true, totals: null, rows: [], removed: null, fewScenes: 0 });
  });

  it('cenas com vídeo da versão atual', () => {
    expect(liveVideoScenes(doc)).toEqual([
      { lessonId: 'a1', nodeId: 'v1' },
      { lessonId: 'a1', nodeId: 'v2' },
      { lessonId: 'a2', nodeId: 'w1' },
    ]);
    expect(liveVideoScenes(null)).toEqual([]);
  });

  it('soma as gravações de uma cena, calcula aprovação e põe primeiro quem tem mais "não gostei"', () => {
    const r = summarizeVideoOpinions(
      {
        scenes: [
          { lessonId: 'a1', nodeId: 'v1', sceneHash: 'h0', up: 4, down: 1 },
          { lessonId: 'a1', nodeId: 'v1', sceneHash: 'h1', up: 6, down: 1 },
          { lessonId: 'a1', nodeId: 'v2', sceneHash: 'h2', up: 3, down: 9 },
        ],
        reactors: 25,
        removedReactors: 0,
      },
      doc,
    );
    expect(r.empty).toBe(false);
    expect(r.rows.map((x) => x.nodeId)).toEqual(['v2', 'v1']);
    expect(r.rows[0]).toMatchObject({ lessonTitle: 'Primeira aula', up: 3, down: 9, approval: 25, few: false, olderRecording: false });
    expect(r.rows[0]!.sceneLabel).toMatch(/^“Hoje você vai aprender/);
    // v1 tem opiniões da gravação h0 (anterior à atual h1)
    expect(r.rows[1]).toMatchObject({ sceneLabel: 'Abertura', up: 10, down: 2, approval: 83, olderRecording: true });
    expect(r.totals).toEqual({ up: 13, down: 11, approval: 54 });
  });

  it('grupo mínimo (quando configurado em 10): cena com menos opiniões não mostra números e fica fora dos totais', () => {
    const r = summarizeVideoOpinions(
      {
        scenes: [
          { lessonId: 'a1', nodeId: 'v1', sceneHash: 'h1', up: 8, down: 4 },
          { lessonId: 'a2', nodeId: 'w1', sceneHash: 'h3', up: 1, down: 2 },
        ],
        reactors: 14,
        removedReactors: 0,
      },
      doc,
      10,
    );
    const few = r.rows.find((x) => x.nodeId === 'w1')!;
    expect(few).toMatchObject({ few: true, up: null, down: null, approval: null });
    expect(r.rows.at(-1)!.nodeId).toBe('w1');
    expect(r.fewScenes).toBe(1);
    // totais = só a cena visível: os 3 votos da cena escondida não aparecem por diferença
    expect(r.totals).toEqual({ up: 8, down: 4, approval: 67 });
  });

  it('grupo mínimo (quando configurado em 10): menos pessoas no curso inteiro, sem totais', () => {
    const r = summarizeVideoOpinions({ scenes: [{ lessonId: 'a1', nodeId: 'v1', sceneHash: 'h1', up: 2, down: 1 }], reactors: 3, removedReactors: 0 }, doc, 10);
    expect(r.totals).toBeNull();
    expect(r.empty).toBe(false);
    expect(r.rows[0]!.few).toBe(true);
  });

  it('padrão do produto: os números aparecem a partir da primeira opinião', () => {
    const r = summarizeVideoOpinions({ scenes: [{ lessonId: 'a1', nodeId: 'v1', sceneHash: 'h1', up: 1, down: 0 }, { lessonId: 'a2', nodeId: 'w1', sceneHash: 'h3', up: 0, down: 1 }], reactors: 2, removedReactors: 0 }, doc);
    expect(r.rows.every((x) => x.few === false)).toBe(true);
    expect(r.rows.find((x) => x.nodeId === 'w1')).toMatchObject({ up: 0, down: 1, approval: 0 });
    expect(r.totals).toEqual({ up: 1, down: 1, approval: 50 });
    expect(r.fewScenes).toBe(0);
  });

  it('cenas que saíram do curso: uma linha à parte, que conta no total quando passa do mínimo', () => {
    const base = [{ lessonId: 'a1', nodeId: 'v1', sceneHash: 'h1', up: 10, down: 0 }];
    const gone = [
      { lessonId: 'a1', nodeId: 'antiga', sceneHash: 'hx', up: 2, down: 5 },
      { lessonId: 'aula_removida', nodeId: 'c1', sceneHash: null, up: 4, down: 1 },
    ];
    const visible = summarizeVideoOpinions({ scenes: [...base, ...gone], reactors: 20, removedReactors: 11 }, doc, 10);
    expect(visible.rows.map((x) => x.nodeId)).toEqual(['v1']);
    expect(visible.removed).toEqual({ up: 6, down: 6, approval: 50, few: false });
    expect(visible.totals).toEqual({ up: 16, down: 6, approval: 73 });
    const hidden = summarizeVideoOpinions({ scenes: [...base, ...gone], reactors: 12, removedReactors: 4 }, doc, 10);
    expect(hidden.removed).toEqual({ up: null, down: null, approval: null, few: true });
    expect(hidden.totals).toEqual({ up: 10, down: 0, approval: 100 });
  });

  it('ordenação: por aprovação, gostei e ordem do curso; poucas opiniões sempre no fim', () => {
    const r = summarizeVideoOpinions(
      {
        scenes: [
          { lessonId: 'a1', nodeId: 'v1', sceneHash: 'h1', up: 12, down: 0 },
          { lessonId: 'a1', nodeId: 'v2', sceneHash: 'h2', up: 5, down: 5 },
          { lessonId: 'a2', nodeId: 'w1', sceneHash: 'h3', up: 1, down: 0 },
        ],
        reactors: 30,
        removedReactors: 0,
      },
      doc,
    );
    expect(sortOpinionRows(r.rows, 'approval', 'asc').map((x) => x.nodeId)).toEqual(['v2', 'v1', 'w1']);
    expect(sortOpinionRows(r.rows, 'up', 'desc').map((x) => x.nodeId)).toEqual(['v1', 'v2', 'w1']);
    expect(sortOpinionRows(r.rows, 'course', 'asc').map((x) => x.nodeId)).toEqual(['v1', 'v2', 'w1']);
    expect(sortOpinionRows(r.rows, 'course', 'desc').map((x) => x.nodeId)).toEqual(['w1', 'v2', 'v1']);
  });

  it('rótulo da cena: título, senão o começo da fala, senão o texto', () => {
    const nodes = doc.modules[0]!.lessons[0]!.graph.nodes;
    expect(sceneLabelOf(nodes[0]!)).toBe('Abertura');
    expect(sceneLabelOf(nodes[2]!)).toBe('Só texto');
  });
});
