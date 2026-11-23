import { describe, expect, it } from 'vitest';
import { ElevenLabsAdapter, ElevenLabsError, dialogueCaptionWords, parseDialogueTimestampsResponse, partSegmentsToEpisode } from '../src';

const seg = (voice_id: string, start: number, end: number, dialogue_input_index: number, extra: Record<string, unknown> = {}) => ({
  voice_id, start_time_seconds: start, end_time_seconds: end, character_start_index: 0, character_end_index: 3, dialogue_input_index, ...extra,
});
const body = (o: Record<string, unknown>) => JSON.stringify({ audio_base64: Buffer.from('ID3fake').toString('base64'), ...o });

describe('podcast em vídeo: resposta do diálogo com tempos', () => {
  it('corpo bom: áudio, trechos em ordem de início e alinhamento', () => {
    const raw = new TextEncoder().encode(body({
      voice_segments: [seg('vB', 2, 3.5, 1), seg('vA', 0, 1.9, 0)],
      alignment: { characters: ['O', 'i'], character_start_times_seconds: [0, 0.1], character_end_times_seconds: [0.1, 0.2] },
    }));
    const r = parseDialogueTimestampsResponse(raw);
    expect(Buffer.from(r.audio).toString()).toBe('ID3fake');
    expect(r.mime).toBe('audio/mpeg');
    expect(r.voiceSegments).toEqual([
      { voiceId: 'vA', start: 0, end: 1.9, charStart: 0, charEnd: 3, inputIndex: 0 },
      { voiceId: 'vB', start: 2, end: 3.5, charStart: 0, charEnd: 3, inputIndex: 1 },
    ]);
    expect(r.alignment).toEqual({ characters: ['O', 'i'], startTimes: [0, 0.1], endTimes: [0.1, 0.2] });
    // o mesmo corpo como texto (relido do storage) dá o mesmo resultado
    expect(parseDialogueTimestampsResponse(new TextDecoder().decode(raw)).voiceSegments).toEqual(r.voiceSegments);
  });

  it('tolerante: ignora trecho inválido, usa normalized_alignment e aceita alinhamento ausente ou torto', () => {
    const r = parseDialogueTimestampsResponse(body({
      voice_segments: [
        seg('vA', 1, 0.5, 0), // fim antes do início
        seg('vA', Number.NaN, 2, 0),
        { voice_id: 'vA', start_time_seconds: 0, end_time_seconds: 1 }, // sem índice da entrada
        seg('', 0, 1, 0),
        seg('vB', 3, 4, 1, { character_start_index: 'x' }),
        seg('vA', 0.2, 2.5, 0),
      ],
      alignment: { characters: ['a', 'b'], character_start_times_seconds: [0], character_end_times_seconds: [1, 2] },
      normalized_alignment: { characters: ['a'], character_start_times_seconds: [0], character_end_times_seconds: [0.5] },
    }));
    expect(r.voiceSegments.map((s) => [s.voiceId, s.start, s.end, s.inputIndex, s.charStart])).toEqual([['vA', 0.2, 2.5, 0, 0], ['vB', 3, 4, 1, 0]]);
    expect(r.alignment).toEqual({ characters: ['a'], startTimes: [0], endTimes: [0.5] });
    expect(parseDialogueTimestampsResponse(body({ voice_segments: [seg('vA', 0, 1, 0)], alignment: null })).alignment).toBeUndefined();
  });

  it('estrito no essencial: sem áudio, sem trecho válido ou JSON torto = erro NÃO repetível (já foi cobrado)', () => {
    const cases = [
      JSON.stringify({ voice_segments: [seg('vA', 0, 1, 0)] }),
      body({ voice_segments: [] }),
      body({ voice_segments: [seg('vA', 1, 1, 0)] }),
      body({}),
      '{não é json',
    ];
    for (const c of cases) {
      let err: unknown;
      try {
        parseDialogueTimestampsResponse(c);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(ElevenLabsError);
      expect((err as ElevenLabsError).status).toBe(200);
      expect((err as ElevenLabsError).retryable).toBe(false);
    }
  });
});

describe('podcast em vídeo: trechos na linha do tempo do episódio', () => {
  const inputs = [
    { text: 'Primeira fala do A. [laughs] Segunda.', voice_id: 'vA', falaIds: ['f1', 'f2'] },
    { text: 'Resposta do B.', voice_id: 'vB', falaIds: ['f3'] },
  ];

  it('soma o deslocamento, troca a voz por A/B, traz falas e texto; descarta voz ou entrada desconhecida', () => {
    const out = partSegmentsToEpisode({
      inputs,
      segments: [
        { voiceId: 'vB', start: 3, end: 4.2, inputIndex: 1 },
        { voiceId: 'vA', start: 0, end: 2.8, inputIndex: 0 },
        { voiceId: 'vX', start: 4.5, end: 5, inputIndex: 1 },
        { voiceId: 'vA', start: 5, end: 6, inputIndex: 7 },
      ],
    }, { A: 'vA', B: 'vB' }, 10.5);
    expect(out).toEqual([
      { speaker: 'A', start: 10.5, end: 13.3, falaIds: ['f1', 'f2'], text: inputs[0]!.text },
      { speaker: 'B', start: 13.5, end: 14.7, falaIds: ['f3'], text: 'Resposta do B.' },
    ]);
  });

  it('uma entrada em vários trechos: o texto é repartido pela duração, sem repetir', () => {
    const out = partSegmentsToEpisode({
      inputs: [{ text: 'um dois três quatro cinco seis sete oito', voice_id: 'vA', falaIds: ['f1'] }],
      segments: [{ voiceId: 'vA', start: 0, end: 1, inputIndex: 0 }, { voiceId: 'vA', start: 2, end: 5, inputIndex: 0 }],
    }, { A: 'vA', B: 'vB' }, 0);
    expect(out.map((s) => s.text)).toEqual(['um dois', 'três quatro cinco seis sete oito']);
    expect(out.every((s) => s.falaIds[0] === 'f1')).toBe(true);
  });
});

describe('podcast em vídeo: palavras das legendas', () => {
  it('palavras com tempo, deslocadas; marcas entre colchetes fora', () => {
    const text = 'Oi, [laughs] tudo bem?[jumping in] Sim';
    const characters = [...text];
    const startTimes = characters.map((_, i) => i * 0.1);
    const endTimes = characters.map((_, i) => i * 0.1 + 0.08);
    const words = dialogueCaptionWords({ characters, startTimes, endTimes }, 2);
    expect(words.map((w) => w.text)).toEqual(['Oi,', 'tudo', 'bem?', 'Sim']);
    expect(words[0]).toEqual({ text: 'Oi,', start: 2, end: 2.28 });
    const sim = text.indexOf('Sim');
    expect(words[3]).toEqual({ text: 'Sim', start: Math.round((2 + sim * 0.1) * 1000) / 1000, end: Math.round((2 + (sim + 2) * 0.1 + 0.08) * 1000) / 1000 });
    expect(dialogueCaptionWords({ characters: [], startTimes: [], endTimes: [] }, 0)).toEqual([]);
  });
});

describe('ElevenLabs: diálogo com tempos (fetch falso)', () => {
  it('POST em /v1/text-to-dialogue/with-timestamps, aceita JSON e devolve o corpo bruto', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const payload = body({ voice_segments: [seg('vA', 0, 1, 0)] });
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(payload, { status: 200, headers: { 'content-type': 'application/json', 'character-cost': '12', 'request-id': 'req_1' } });
    }) as unknown as typeof fetch;
    const r = await new ElevenLabsAdapter('k', 'https://el.test', fake).textToDialogueWithTimestampsRaw({ inputs: [{ text: 'Oi', voice_id: 'vA' }, { text: 'Olá', voice_id: 'vB' }], modelId: 'eleven_v4' });
    expect(calls[0]!.url).toBe('https://el.test/v1/text-to-dialogue/with-timestamps?output_format=mp3_44100_128');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>).accept).toBe('application/json');
    expect((calls[0]!.init.headers as Record<string, string>)['xi-api-key']).toBe('k');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ inputs: [{ text: 'Oi', voice_id: 'vA' }, { text: 'Olá', voice_id: 'vB' }], model_id: 'eleven_v4', language_code: 'pt' });
    expect(new TextDecoder().decode(r.raw)).toBe(payload);
    expect(r).toMatchObject({ characterCost: 12, requestId: 'req_1', chars: 5 });
    expect(parseDialogueTimestampsResponse(r.raw).voiceSegments).toHaveLength(1);
  });

  it('erro HTTP vira ElevenLabsError; acima de 2.000 caracteres ou sem falas recusa sem chamar', async () => {
    let called = 0;
    const fake400 = (async () => {
      called++;
      return new Response('bad voice', { status: 400 });
    }) as unknown as typeof fetch;
    const el = new ElevenLabsAdapter('k', 'https://el.test', fake400);
    await expect(el.textToDialogueWithTimestampsRaw({ inputs: [{ text: 'a', voice_id: 'v' }], modelId: 'eleven_v4' })).rejects.toMatchObject({ status: 400, retryable: false });
    expect(called).toBe(1);
    await expect(el.textToDialogueWithTimestampsRaw({ inputs: [{ text: 'x'.repeat(1500), voice_id: 'v' }, { text: 'y'.repeat(501), voice_id: 'w' }], modelId: 'eleven_v4' })).rejects.toMatchObject({ status: 400, retryable: false });
    await expect(el.textToDialogueWithTimestampsRaw({ inputs: [], modelId: 'eleven_v4' })).rejects.toBeInstanceOf(ElevenLabsError);
    expect(called).toBe(1);
    const fake503 = (async () => new Response('busy', { status: 503 })) as unknown as typeof fetch;
    await expect(new ElevenLabsAdapter('k', 'https://el.test', fake503).textToDialogueWithTimestampsRaw({ inputs: [{ text: 'a', voice_id: 'v' }], modelId: 'eleven_v4' })).rejects.toMatchObject({ status: 503, retryable: true });
  });
});
