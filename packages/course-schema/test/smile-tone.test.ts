import { describe, expect, it } from 'vitest';
import { isSmileGesture, neutralGestureFor, SAFE_GESTURES, smileOffTone } from '../src/direction';

describe('sorriso fora de hora', () => {
  it('reconhece gestos com sorriso', () => {
    expect(isSmileGesture('smiles softly, welcoming')).toBe(true);
    expect(isSmileGesture('grins, pleased')).toBe(true);
    expect(isSmileGesture('nods slightly, attentive')).toBe(false);
    expect(isSmileGesture(undefined)).toBe(false);
  });

  it('fala séria, de erro ou de alerta com sorriso: aviso forte', () => {
    expect(smileOffTone({ line: 'O erro mais comum é prometer prazo sem consultar o estoque.', motionPrompt: 'smiles softly, welcoming' })).toBe('serious');
    expect(smileOffTone({ line: 'Cuidado: não use desconto como primeira resposta.', motionPrompt: 'smiles broadly, pleased' })).toBe('serious');
    expect(smileOffTone({ line: 'Isso gera multa e reclamação do cliente.', motionPrompt: 'smiles, warm' })).toBe('serious');
  });

  it('fala explicativa com sorriso: aviso leve', () => {
    expect(smileOffTone({ line: 'A proposta tem três partes: diagnóstico, solução e próximo passo.', motionPrompt: 'smiles softly, welcoming' })).toBe('explaining');
  });

  it('boas-vindas e retorno positivo: o sorriso cabe', () => {
    expect(smileOffTone({ line: 'Olá, seja bem-vinda ao curso!', motionPrompt: 'smiles softly, welcoming' })).toBeNull();
    expect(smileOffTone({ line: 'Muito bem, você acertou a pergunta.', motionPrompt: 'smiles broadly, pleased' })).toBeNull();
    expect(smileOffTone({ line: 'Parabéns pela conquista.', motionPrompt: 'smiles broadly, pleased' })).toBeNull();
  });

  it('sem sorriso não há aviso; erro vence a palavra calorosa', () => {
    expect(smileOffTone({ line: 'Cuidado com este erro.', motionPrompt: 'nods slightly, attentive' })).toBeNull();
    expect(smileOffTone({ line: 'Ótimo, mas cuidado com o erro de prazo.', motionPrompt: 'smiles softly, welcoming' })).toBe('serious');
  });

  it('a sugestão neutra é do vocabulário seguro e não sorri', () => {
    const safe = SAFE_GESTURES.map((g) => g.prompt);
    for (const tone of ['serious', 'explaining'] as const) {
      expect(safe).toContain(neutralGestureFor(tone));
      expect(isSmileGesture(neutralGestureFor(tone))).toBe(false);
      // com o mesmo gesto num plano vizinho, a alternativa também é do vocabulário seguro e não sorri
      const alt = neutralGestureFor(tone, [neutralGestureFor(tone)]);
      expect(alt).not.toBe(neutralGestureFor(tone));
      expect(safe).toContain(alt);
      expect(isSmileGesture(alt)).toBe(false);
    }
  });
});
