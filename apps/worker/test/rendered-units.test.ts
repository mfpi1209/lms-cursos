import { describe, expect, it } from 'vitest';
import { renderedUnitsOf } from '../src/evaluate';

describe('tomadas gravadas lidas do job (para o avaliador)', () => {
  it('vídeo dirigido: fala e gesto de cada tomada', () => {
    expect(renderedUnitsOf({ units: [{ id: 's1', kind: 'clip', shotIds: ['s1', 's2'], script: 'Olá. Cuidado com o erro.', motionPrompt: 'smiles softly, welcoming' }, { id: 's3', kind: 'audio', shotIds: ['s3'], script: 'Slide.' }], params: { engine: 'avatar_iv' } }))
      .toEqual([{ kind: 'clip', shotIds: ['s1', 's2'], script: 'Olá. Cuidado com o erro.', motionPrompt: 'smiles softly, welcoming' }, { kind: 'audio', shotIds: ['s3'], script: 'Slide.', motionPrompt: null }]);
  });

  it('motor avatar_iii não recebe gesto', () => {
    expect(renderedUnitsOf({ units: [{ kind: 'clip', shotIds: ['s1'], script: 'x', motionPrompt: 'smiles' }], params: { engine: 'avatar_iii' } })![0]!.motionPrompt).toBeNull();
  });

  it('plano único: uma tomada com o gesto da cena', () => {
    expect(renderedUnitsOf({ script: 'Erro comum.', params: { motionPrompt: 'smiles, warm' } })).toEqual([{ kind: 'clip', shotIds: [], script: 'Erro comum.', motionPrompt: 'smiles, warm' }]);
  });

  it('job sem tomadas nem fala (ou ilegível): null, o avaliador usa o rascunho', () => {
    expect(renderedUnitsOf(undefined)).toBeNull();
    expect(renderedUnitsOf({ kind: 'adjust', request: {} })).toBeNull();
    expect(renderedUnitsOf({ units: [{ kind: 'clip' }] })).toBeNull();
  });
});
