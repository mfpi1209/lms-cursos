import { describe, expect, it } from 'vitest';
import type { SceneDirection } from '@lms/course-schema';
import { neutralizeSmiles, smileWarnings } from './direction-model';

const shot = (id: string, layout: string, line: string, motionPrompt?: string) =>
  ({ id, layout, line, framing: 'medium', cameraMove: 'static', transition: 'cut', ...(motionPrompt ? { motionPrompt } : {}) }) as unknown as SceneDirection['shots'][number];

const dir = (shots: SceneDirection['shots']): SceneDirection => ({ version: 1, intent: '', source: 'ai', shots });

describe('aviso de sorriso fora de hora no storyboard', () => {
  const d = dir([
    shot('a', 'presenter', 'Olá, seja bem-vinda!', 'smiles softly, welcoming'),
    shot('b', 'presenter', 'O erro mais comum é prometer prazo sem consultar.', 'smiles broadly, pleased'),
    shot('c', 'presenter_panel', 'A proposta tem três partes.', 'smiles softly, welcoming'),
    shot('d', 'card', 'Cuidado com o desconto.', 'smiles softly, welcoming'),
    shot('e', 'presenter', 'Agora é com você.', 'nods slightly, attentive'),
  ]);

  it('avisa só planos com a apresentadora à vista e sorriso fora de hora', () => {
    expect(smileWarnings(d)).toEqual([
      { shotId: 'b', tone: 'serious' },
      { shotId: 'c', tone: 'explaining' },
    ]);
    expect(smileWarnings(undefined)).toEqual([]);
  });

  it('troca pelo gesto neutro só nos planos avisados', () => {
    const n = neutralizeSmiles(d);
    expect(n.shots.map((s) => s.motionPrompt)).toEqual([
      'smiles softly, welcoming',
      'looks straight into the lens, serious',
      'nods slightly, attentive',
      'smiles softly, welcoming',
      'nods slightly, attentive',
    ]);
    expect(smileWarnings(n)).toEqual([]);
    expect(neutralizeSmiles(n)).toBe(n);
  });

  it('planos seguidos trocados ganham gestos neutros diferentes', () => {
    const n = neutralizeSmiles(dir([
      shot('a', 'presenter', 'Cuidado com o erro de prazo.', 'smiles broadly, pleased'),
      shot('b', 'presenter', 'Evite prometer desconto.', 'smiles softly, welcoming'),
    ]));
    expect(n.shots.map((s) => s.motionPrompt)).toEqual(['looks straight into the lens, serious', 'nods once firmly, confident']);
  });
});
