import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_MEDIA_PRICES, ElevenLabsAdapter, ElevenLabsError, estimatePodcastCost, mergeDialogueInputs, podcastPartKey, quotePodcastParts, splitPodcastParts, type PodcastLineForAudio } from '../src';
import { ffprobe, generateSilenceMp3, generateToneMp3, joinPodcastAudio } from '../src/compose';

const voices = { A: 'voz_curso', B: 'voz_dois' };
const l = (id: string, quem: 'A' | 'B', texto: string): PodcastLineForAudio => ({ id, quem, texto });

describe('podcast: junção de falas e divisão em partes', () => {
  it('falas seguidas da mesma pessoa viram uma entrada só', () => {
    const inputs = mergeDialogueInputs([l('f1', 'A', 'Oi.'), l('f2', 'A', 'Tudo bem?'), l('f3', 'B', 'Tudo.'), l('f4', 'A', '  '), l('f5', 'A', 'Vamos lá.')], voices);
    expect(inputs).toEqual([
      { text: 'Oi. Tudo bem?', voice_id: 'voz_curso', falaIds: ['f1', 'f2'] },
      { text: 'Tudo.', voice_id: 'voz_dois', falaIds: ['f3'] },
      { text: 'Vamos lá.', voice_id: 'voz_curso', falaIds: ['f5'] },
    ]);
  });

  it('partes de até 2.000 caracteres, divididas entre falas e nunca no meio de uma', () => {
    const lines: PodcastLineForAudio[] = [];
    for (let i = 0; i < 40; i++) lines.push(l(`f${i}`, i % 2 ? 'B' : 'A', `${'x'.repeat(150)}${i}`));
    const parts = splitPodcastParts(lines, voices);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(p.chars).toBeLessThanOrEqual(2000);
    // todas as falas, na ordem, cada uma numa parte só
    expect(parts.flatMap((p) => p.falaIds)).toEqual(lines.map((x) => x.id));
    expect(parts.reduce((n, p) => n + p.chars, 0)).toBe(lines.reduce((n, x) => n + x.texto.length, 0));
    // a junção da mesma pessoa respeita o limite por pedido
    const long = mergeDialogueInputs([l('a', 'A', 'y'.repeat(1500)), l('b', 'A', 'z'.repeat(600))], voices);
    expect(long.map((i) => i.falaIds)).toEqual([['a'], ['b']]);
  });

  it('a chave muda com o texto, a voz e o modelo, e é igual para o mesmo pedido', () => {
    const a = podcastPartKey([{ text: 'Oi', voice_id: 'v1' }]);
    expect(podcastPartKey([{ text: 'Oi', voice_id: 'v1' }])).toBe(a);
    expect(podcastPartKey([{ text: 'Oi!', voice_id: 'v1' }])).not.toBe(a);
    expect(podcastPartKey([{ text: 'Oi', voice_id: 'v2' }])).not.toBe(a);
    expect(podcastPartKey([{ text: 'Oi', voice_id: 'v1' }], 'eleven_v3')).not.toBe(a);
    // a mesma parte num roteiro maior tem a mesma chave (reaproveitamento depois de editar outra parte)
    const lines = Array.from({ length: 30 }, (_, i) => l(`f${i}`, i % 2 ? 'B' : 'A', `${'w'.repeat(180)}${i}`));
    const before = splitPodcastParts(lines, voices);
    const edited = lines.map((x, i) => (i === lines.length - 1 ? { ...x, texto: 'mudou' } : x));
    const after = splitPodcastParts(edited, voices);
    expect(after[0]!.key).toBe(before[0]!.key);
    expect(after[after.length - 1]!.key).not.toBe(before[before.length - 1]!.key);
  });

  it('orçamento: dólares pela tabela e créditos a 0,4 por caractere; partes reaproveitadas não custam', () => {
    expect(estimatePodcastCost(1800, DEFAULT_MEDIA_PRICES)).toEqual({ chars: 1800, credits: 720, usd: 0.54 });
    const parts = splitPodcastParts(Array.from({ length: 30 }, (_, i) => l(`f${i}`, i % 2 ? 'B' : 'A', 'v'.repeat(180))), voices);
    const q = quotePodcastParts(parts, new Set([parts[0]!.key]), DEFAULT_MEDIA_PRICES);
    expect(q.parts).toBe(parts.length);
    expect(q.reusedParts).toBe(1);
    expect(q.chargedChars).toBe(q.totalChars - parts[0]!.chars);
    expect(q.estimatedCredits).toBe(Math.ceil(q.chargedChars * 0.4));
  });
});

describe('podcast: cliente do Text to Dialogue (fetch falso, nenhum fornecedor chamado)', () => {
  it('manda as entradas, o modelo e o idioma; devolve o áudio e o custo do cabeçalho', async () => {
    let sent: { url: string; body: unknown; headers: Record<string, string> } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> };
      return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'character-cost': '12', 'request-id': 'req_1' } });
    }) as unknown as typeof fetch;
    const el = new ElevenLabsAdapter('chave-de-teste', 'https://exemplo.invalid', fake);
    const r = await el.textToDialogue({ inputs: [{ text: 'Oi', voice_id: 'v1' }, { text: 'Olá', voice_id: 'v2' }], modelId: 'eleven_v4' });
    expect(sent!.url).toBe('https://exemplo.invalid/v1/text-to-dialogue?output_format=mp3_44100_128');
    expect(sent!.body).toEqual({ inputs: [{ text: 'Oi', voice_id: 'v1' }, { text: 'Olá', voice_id: 'v2' }], model_id: 'eleven_v4', language_code: 'pt' });
    expect(r).toMatchObject({ characterCost: 12, requestId: 'req_1', chars: 5 });
    expect(Array.from(r.bytes)).toEqual([1, 2, 3]);
  });

  it('recusa mais de 2.000 caracteres sem chamar; 429 é repetível, 200 vazio não', async () => {
    let calls = 0;
    const el = new ElevenLabsAdapter('k', 'https://exemplo.invalid', (async () => {
      calls++;
      return new Response('', { status: calls === 1 ? 429 : 200 });
    }) as unknown as typeof fetch);
    await expect(el.textToDialogue({ inputs: [{ text: 'x'.repeat(2001), voice_id: 'v' }], modelId: 'eleven_v4' })).rejects.toThrow(/2000/);
    expect(calls).toBe(0);
    const e1 = await el.textToDialogue({ inputs: [{ text: 'a', voice_id: 'v' }], modelId: 'eleven_v4' }).catch((e) => e);
    expect(e1).toBeInstanceOf(ElevenLabsError);
    expect(e1.retryable).toBe(true);
    const e2 = await el.textToDialogue({ inputs: [{ text: 'a', voice_id: 'v' }], modelId: 'eleven_v4' }).catch((e) => e);
    expect(e2.retryable).toBe(false);
  });
});

describe('podcast: emenda e volume (ffmpeg real)', () => {
  it('emenda as partes num MP3 só, com a soma das durações', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'podcast-'));
    const a = await generateToneMp3(path.join(dir, 'a.mp3'), 1.5);
    const b = await generateToneMp3(path.join(dir, 'b.mp3'), 2);
    const out = path.join(dir, 'final.mp3');
    const r = await joinPodcastAudio({ parts: [a, b], output: out });
    expect(r.durationSeconds).toBeGreaterThan(3.2);
    expect(r.durationSeconds).toBeLessThan(3.9);
    expect(r.outputI).not.toBeNull();
    expect(Math.abs((r.outputI ?? 0) + 16)).toBeLessThan(2);
    const probe = await ffprobe(out);
    expect(probe.hasAudio).toBe(true);
  }, 60_000);

  it('silêncio da demonstração com a duração pedida', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'podcast-'));
    const out = await generateSilenceMp3(path.join(dir, 's.mp3'), 4);
    const probe = await ffprobe(out);
    expect(Math.round(probe.durationSeconds)).toBe(4);
  }, 30_000);
});
