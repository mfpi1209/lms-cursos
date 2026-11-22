import { describe, expect, it } from 'vitest';
import { nextReaction, reactionsForLesson, settleReaction } from './video-reactions-state';

describe('joinha nos vídeos: regras do player', () => {
  it('um exclui o outro; clicar de novo no marcado desmarca', () => {
    expect(nextReaction(null, 'up')).toBe('up');
    expect(nextReaction('up', 'down')).toBe('down');
    expect(nextReaction('down', 'down')).toBeNull();
    expect(nextReaction('up', 'up')).toBeNull();
  });

  it('só as marcações da aula aberta', () => {
    expect(
      reactionsForLesson(
        [
          { lessonId: 'a1', nodeId: 'v1', value: 'up' },
          { lessonId: 'a2', nodeId: 'v9', value: 'down' },
        ],
        'a1',
      ),
    ).toEqual({ v1: 'up' });
  });

  it('servidor recusou: volta ao que valia antes; aceitou: fica o que ele confirmou', () => {
    const optimistic = { v1: 'down' as const };
    expect(settleReaction(optimistic, { nodeId: 'v1', seq: 1, latestSeq: 1, ok: false, previous: 'up' })).toEqual({ v1: 'up' });
    expect(settleReaction(optimistic, { nodeId: 'v1', seq: 1, latestSeq: 1, ok: false, previous: null })).toEqual({});
    expect(settleReaction({}, { nodeId: 'v1', seq: 1, latestSeq: 1, ok: true, previous: 'up', confirmed: null })).toEqual({});
  });

  it('cliques rápidos: a resposta de um clique antigo não desfaz o mais recente', () => {
    const now = { v1: 'up' as const };
    expect(settleReaction(now, { nodeId: 'v1', seq: 1, latestSeq: 2, ok: false, previous: null })).toBe(now);
  });
});
