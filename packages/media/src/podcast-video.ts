import { createHash } from 'node:crypto';
import { ElevenLabsError, type ElevenLabsAlignment } from './elevenlabs';
import { PODCAST_LANGUAGE, PODCAST_MODEL_ID, PODCAST_OUTPUT_FORMAT, splitPodcastParts, type DialogueInput, type PodcastLineForAudio, type PodcastPartPlan } from './podcast';
import { mediaPriceTable, type MediaPrices } from './pricing';

/**
 * Podcast em VÍDEO do curso, a parte que depende dos fornecedores (sem rede aqui; tudo puro):
 * - o diálogo do ElevenLabs COM o tempo de cada fala (`POST /v1/text-to-dialogue/with-timestamps`, documentação
 *   consultada em 2026-11-22): resposta JSON `{ audio_base64, voice_segments[], alignment?, normalized_alignment? }`;
 *   cada `voice_segment` traz `voice_id`, `start_time_seconds`, `end_time_seconds`, `character_start_index`,
 *   `character_end_index` (exclusivo) e `dialogue_input_index` (a entrada do pedido a que o trecho pertence);
 * - as chaves de reaproveitamento (parte do áudio, tomada de avatar, clipe da dupla);
 * - o pedido do clipe mudo da dupla (plano aberto).
 * O plano de cortes e o orçamento ficam em `@lms/course-schema` (podcast-video), que roda também no navegador.
 */
export const PODCAST_VIDEO_PIPELINE_VERSION = 'podcast-video-1';
/** motor de vídeo do HeyGen usado nas tomadas (o mesmo das cenas com o visual sentado) */
export const PODCAST_VIDEO_ENGINE = 'avatar_iv' as const;
/** clipe mudo da dupla: duração e modelo */
export const PODCAST_VIDEO_WIDE_SECONDS = 10;
export const PODCAST_VIDEO_WIDE_MODEL = 'seedance_2' as const;

export interface DialogueVoiceSegment {
  voiceId: string;
  /** segundos desde o começo do áudio DESTE pedido */
  start: number;
  end: number;
  charStart: number;
  /** exclusivo */
  charEnd: number;
  /** índice da entrada (`inputs[i]`) do pedido */
  inputIndex: number;
}

export interface DialogueTimestampsResult {
  audio: Uint8Array;
  mime: 'audio/mpeg';
  voiceSegments: DialogueVoiceSegment[];
  alignment?: ElevenLabsAlignment;
}

/**
 * Interpreta o corpo bruto de `/v1/text-to-dialogue/with-timestamps`. Qualquer problema é `ElevenLabsError` NÃO
 * repetível (status 200: o corpo veio de um pedido já cobrado). Pode ser chamado de novo sobre o corpo guardado no
 * storage, sem nova cobrança. Exige `audio_base64` e ao menos um `voice_segment` válido (tempos finitos, fim > início).
 */
export function parseDialogueTimestampsResponse(raw: Uint8Array | string): DialogueTimestampsResult {
  const bad = (m: string) => new ElevenLabsError(200, `ElevenLabs: ${m}`, { retryable: false });
  let j: any;
  try {
    j = JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8'));
  } catch {
    throw bad('resposta 200 do diálogo com tempos não é JSON válido');
  }
  if (typeof j?.audio_base64 !== 'string' || !j.audio_base64) throw bad('diálogo com tempos sem audio_base64');
  const audio = new Uint8Array(Buffer.from(j.audio_base64, 'base64'));
  if (!audio.byteLength) throw bad('diálogo com tempos com áudio vazio');
  // tolerante: trecho inválido é ignorado; o que sobra vai em ordem de início
  const voiceSegments: DialogueVoiceSegment[] = [];
  // null/ausente não vira 0 (Number(null) === 0)
  const num = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : Number.NaN);
  for (const v of Array.isArray(j.voice_segments) ? j.voice_segments : []) {
    const start = num(v?.start_time_seconds);
    const end = num(v?.end_time_seconds);
    const inputIndex = num(v?.dialogue_input_index);
    if (typeof v?.voice_id !== 'string' || !v.voice_id) continue;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end <= 0) continue;
    if (!Number.isInteger(inputIndex) || inputIndex < 0) continue;
    const charStart = num(v.character_start_index);
    const charEnd = num(v.character_end_index);
    voiceSegments.push({
      voiceId: v.voice_id,
      start: Math.max(0, start),
      end,
      charStart: Number.isFinite(charStart) ? charStart : 0,
      charEnd: Number.isFinite(charEnd) ? charEnd : 0,
      inputIndex,
    });
  }
  if (!voiceSegments.length) throw bad('diálogo com tempos sem nenhum voice_segment válido');
  voiceSegments.sort((a, b) => a.start - b.start || a.inputIndex - b.inputIndex || a.end - b.end);
  // alinhamento por caractere é opcional (legendas): inconsistente = ausente
  const parseAlignment = (a: any): ElevenLabsAlignment | undefined => {
    if (!a || !Array.isArray(a.characters)) return undefined;
    const characters = a.characters.map(String);
    const startTimes = (Array.isArray(a.character_start_times_seconds) ? a.character_start_times_seconds : []).map(Number);
    const endTimes = (Array.isArray(a.character_end_times_seconds) ? a.character_end_times_seconds : []).map(Number);
    if (!characters.length || startTimes.length !== characters.length || endTimes.length !== characters.length) return undefined;
    if (startTimes.some((t: number) => !Number.isFinite(t)) || endTimes.some((t: number) => !Number.isFinite(t))) return undefined;
    return { characters, startTimes, endTimes };
  };
  const alignment = parseAlignment(j.alignment) ?? parseAlignment(j.normalized_alignment);
  return { audio, mime: 'audio/mpeg', voiceSegments, ...(alignment ? { alignment } : {}) };
}

/** Chave de uma parte do áudio COM tempos (não se mistura com a chave do podcast só em áudio). */
export function podcastVideoPartKey(inputs: readonly Pick<DialogueInput, 'text' | 'voice_id'>[], modelId: string = PODCAST_MODEL_ID, outputFormat: string = PODCAST_OUTPUT_FORMAT): string {
  return createHash('sha256').update(JSON.stringify({ k: 'podcast-video-part', i: inputs.map((x) => [x.voice_id, x.text]), m: modelId, f: outputFormat, l: PODCAST_LANGUAGE })).digest('hex');
}

/** As mesmas partes do podcast em áudio (até 2.000 caracteres, divididas entre falas), com a chave do pedido com tempos. */
export function splitPodcastVideoParts(lines: readonly PodcastLineForAudio[], voices: { A: string; B: string }, opts: { maxChars?: number; modelId?: string } = {}): PodcastPartPlan[] {
  return splitPodcastParts(lines, voices, opts).map((p) => ({ ...p, key: podcastVideoPartKey(p.inputs, opts.modelId) }));
}

/**
 * Trechos de voz de UMA parte na linha do tempo do episódio: soma `offsetSeconds` (onde a parte começa no
 * áudio-mestre), troca a voz por quem fala (A/B) e traz as falas e o texto da entrada (`inputIndex`). Trecho de voz
 * desconhecida ou de entrada que não existe é descartado.
 */
export function partSegmentsToEpisode(
  part: { inputs: ReadonlyArray<{ text: string; voice_id: string; falaIds: string[] }>; segments: ReadonlyArray<{ voiceId: string; start: number; end: number; inputIndex: number }> },
  voices: { A: string; B: string },
  offsetSeconds: number,
): Array<{ speaker: 'A' | 'B'; start: number; end: number; falaIds: string[]; text: string }> {
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const speakerOf = (voiceId: string): 'A' | 'B' | null => (voiceId === voices.A ? 'A' : voiceId === voices.B ? 'B' : null);
  const valid = part.segments
    .filter((s) => speakerOf(s.voiceId) && part.inputs[s.inputIndex] && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .slice()
    .sort((a, b) => a.start - b.start || a.inputIndex - b.inputIndex);
  // uma entrada pode vir em vários trechos (interrupção, pausa longa): o texto é repartido entre eles pela duração,
  // em palavras inteiras, para que o mesmo texto (e o mesmo riso) não conte duas vezes; os índices de caractere
  // da resposta não são usados (a documentação não diz se contam as marcas entre colchetes)
  const byInput = new Map<number, typeof valid>();
  for (const s of valid) byInput.set(s.inputIndex, [...(byInput.get(s.inputIndex) ?? []), s]);
  const textOf = new Map<(typeof valid)[number], string>();
  for (const [idx, segs] of byInput) {
    const text = part.inputs[idx]!.text;
    if (segs.length === 1) {
      textOf.set(segs[0]!, text);
      continue;
    }
    const words = text.split(/\s+/).filter(Boolean);
    const total = segs.reduce((n, s) => n + (s.end - s.start), 0);
    let acc = 0;
    let from = 0;
    segs.forEach((s, i) => {
      acc += s.end - s.start;
      const to = i === segs.length - 1 ? words.length : Math.round((acc / total) * words.length);
      textOf.set(s, words.slice(from, Math.max(from, to)).join(' '));
      from = Math.max(from, to);
    });
  }
  return valid.map((s) => ({
    speaker: speakerOf(s.voiceId)!,
    start: r3(s.start + offsetSeconds),
    end: r3(s.end + offsetSeconds),
    falaIds: [...part.inputs[s.inputIndex]!.falaIds],
    text: textOf.get(s) ?? '',
  }));
}

/**
 * Palavras com tempo para as legendas, a partir do alinhamento por caractere de uma parte, somando `offsetSeconds`.
 * As marcas entre colchetes (`[laughs]`, `[jumping in]`…) não viram legenda.
 */
export function dialogueCaptionWords(alignment: ElevenLabsAlignment, offsetSeconds: number): Array<{ text: string; start: number; end: number }> {
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const out: Array<{ text: string; start: number; end: number }> = [];
  let text = '';
  let start = 0;
  let end = 0;
  let inTag = false;
  const flush = () => {
    const t = text.trim();
    if (t) out.push({ text: t, start: r3(start + offsetSeconds), end: r3(Math.max(start, end) + offsetSeconds) });
    text = '';
  };
  const n = Math.min(alignment.characters.length, alignment.startTimes.length, alignment.endTimes.length);
  for (let i = 0; i < n; i++) {
    const c = alignment.characters[i]!;
    if (inTag) {
      if (c === ']') inTag = false;
      continue;
    }
    if (c === '[') {
      inTag = true;
      flush();
      continue;
    }
    if (/^\s*$/.test(c)) {
      flush();
      continue;
    }
    if (!text) start = alignment.startTimes[i]!;
    text += c;
    end = alignment.endTimes[i]!;
  }
  flush();
  return out;
}

/** Chave de uma tomada de avatar: o mesmo visual, motor, resolução e o MESMO áudio dão o mesmo vídeo. */
export function podcastVideoTakeKey(input: { lookId: string; engine: string; resolution: string; audioSha256: string }): string {
  return createHash('sha256').update(JSON.stringify({ k: 'podcast-video-take', v: PODCAST_VIDEO_PIPELINE_VERSION, l: input.lookId, e: input.engine, r: input.resolution, a: input.audioSha256 })).digest('hex');
}

/** Chave do clipe mudo da dupla: os dois visuais (na ordem A, B), o pedido, o modelo, a duração e a resolução. */
export function podcastVideoWideKey(input: { lookIds: readonly string[]; prompt: string; model: string; seconds: number; resolution: string }): string {
  return createHash('sha256').update(JSON.stringify({ k: 'podcast-video-wide', v: PODCAST_VIDEO_PIPELINE_VERSION, l: input.lookIds, p: input.prompt, m: input.model, s: input.seconds, r: input.resolution })).digest('hex');
}

/**
 * Pedido (em inglês) do clipe mudo da dupla para o plano aberto: os dois sentados frente a frente numa mesa de
 * podcast, câmera fixa, bocas fechadas, um olha para o outro (kit de prompts, M2 câmera C e M11 P-ABERTO-MUDO).
 * Sem texto legível em cena.
 */
export function podcastVideoWidePrompt(): string {
  return [
    'Locked-off wide shot on a tripod at seated eye level from the end of a wooden podcast table, 28mm lens, symmetrical composition.',
    'The two people from the reference images sit on opposite sides of the table, facing each other: the first person on the left side facing right, the second person on the right side facing left.',
    'Two black dynamic broadcast microphones on articulated boom arms, each just below chin height; ears uncovered, no headphones.',
    'Both stay seated with lips closed the whole time; one gives a small slow nod, the other glances down at a notepad and back up. Calm, natural, almost still.',
    'Soft warm key light on the faces, darker slightly cooler background. Camera does not move.',
  ].join(' ');
}

/** Preços do orçamento do podcast em vídeo, tirados da tabela de preços de mídia. */
export function podcastVideoPrices(prices: MediaPrices = mediaPriceTable()): { elevenLabsUsdPer1kChars: number; heygenUsdPerSecond: number; heygenCinematicUsdPerSecond: number } {
  return { elevenLabsUsdPer1kChars: prices.elevenLabsUsdPer1kChars, heygenUsdPerSecond: prices.heygenUsdPerSecond, heygenCinematicUsdPerSecond: prices.heygenCinematicUsdPerSecond };
}
