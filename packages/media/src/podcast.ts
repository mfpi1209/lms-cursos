import { createHash } from 'node:crypto';
import { mediaPriceTable, type MediaPrices } from './pricing';

/**
 * Gravação do podcast do curso no ElevenLabs (Text to Dialogue, documentação consultada em 2026-11-22 e piloto de
 * escuta do mesmo dia):
 * - POST /v1/text-to-dialogue?output_format=mp3_44100_128, corpo `{ inputs: [{ text, voice_id }], model_id, language_code }`;
 * - até 2.000 caracteres por pedido: o episódio vai em partes, divididas entre falas (nunca no meio de uma);
 * - falas seguidas da mesma pessoa viram uma entrada só;
 * - custo medido no piloto: 0,4 crédito por caractere (cabeçalho `character-cost`).
 *
 * Tudo aqui é puro (sem rede): a divisão em partes, a chave de reaproveitamento de cada parte e o orçamento.
 */
export const PODCAST_MODEL_ID = 'eleven_v4';
export const PODCAST_OUTPUT_FORMAT = 'mp3_44100_128';
export const PODCAST_LANGUAGE = 'pt';
export const PODCAST_REQUEST_MAX_CHARS = 2000;
/** créditos de caractere por caractere de roteiro (medido no piloto) */
export const PODCAST_CREDITS_PER_CHAR = 0.4;
/** versão da emenda (concat + volume); entra só nos metadados do arquivo final */
export const PODCAST_JOIN_VERSION = 'podcast-join-1';

export interface PodcastLineForAudio {
  id: string;
  quem: 'A' | 'B';
  texto: string;
}

export interface DialogueInput {
  text: string;
  voice_id: string;
  /** falas que viraram esta entrada (consecutivas, da mesma pessoa) */
  falaIds: string[];
}

export interface PodcastPartPlan {
  index: number;
  inputs: DialogueInput[];
  chars: number;
  falaIds: string[];
  /** chave de reaproveitamento (texto + vozes + modelo + formato) */
  key: string;
}

/** Junta falas seguidas da mesma pessoa numa entrada só, sem passar do limite por pedido. */
export function mergeDialogueInputs(lines: readonly PodcastLineForAudio[], voices: { A: string; B: string }, maxChars = PODCAST_REQUEST_MAX_CHARS): DialogueInput[] {
  const out: DialogueInput[] = [];
  for (const l of lines) {
    const text = l.texto.trim();
    if (!text) continue;
    const voice = voices[l.quem];
    const last = out[out.length - 1];
    if (last && last.voice_id === voice && last.text.length + 1 + text.length <= maxChars) {
      last.text = `${last.text} ${text}`;
      last.falaIds.push(l.id);
    } else {
      out.push({ text, voice_id: voice, falaIds: [l.id] });
    }
  }
  return out;
}

/** Chave de uma parte: o que muda o áudio (textos, vozes, modelo, formato e idioma). */
export function podcastPartKey(inputs: readonly Pick<DialogueInput, 'text' | 'voice_id'>[], modelId = PODCAST_MODEL_ID, outputFormat = PODCAST_OUTPUT_FORMAT): string {
  return createHash('sha256').update(JSON.stringify({ k: 'podcast-part', i: inputs.map((x) => [x.voice_id, x.text]), m: modelId, f: outputFormat, l: PODCAST_LANGUAGE })).digest('hex');
}

/**
 * Divide o roteiro em partes de até `maxChars` caracteres, entre entradas (nunca no meio de uma fala). Uma fala
 * maior que o limite (não deveria acontecer: a fala tem no máximo 600) vai sozinha e o pedido recusa; quem chama
 * valida antes.
 */
export function splitPodcastParts(lines: readonly PodcastLineForAudio[], voices: { A: string; B: string }, opts: { maxChars?: number; modelId?: string } = {}): PodcastPartPlan[] {
  const maxChars = opts.maxChars ?? PODCAST_REQUEST_MAX_CHARS;
  const inputs = mergeDialogueInputs(lines, voices, maxChars);
  const parts: Array<{ inputs: DialogueInput[]; chars: number }> = [];
  for (const input of inputs) {
    const cur = parts[parts.length - 1];
    if (cur && cur.chars + input.text.length <= maxChars) {
      cur.inputs.push(input);
      cur.chars += input.text.length;
    } else {
      parts.push({ inputs: [input], chars: input.text.length });
    }
  }
  return parts.map((p, index) => ({ index, inputs: p.inputs, chars: p.chars, falaIds: p.inputs.flatMap((i) => i.falaIds), key: podcastPartKey(p.inputs, opts.modelId) }));
}

export interface PodcastCostEstimate {
  chars: number;
  credits: number;
  usd: number;
}

/** Orçamento: dólares pela tabela de preços do ElevenLabs (por mil caracteres) e créditos pelo que o piloto mediu. */
export function estimatePodcastCost(chars: number, prices: MediaPrices = mediaPriceTable()): PodcastCostEstimate {
  const c = Math.max(0, Math.round(chars));
  return { chars: c, credits: Math.ceil(c * PODCAST_CREDITS_PER_CHAR), usd: Math.round((c / 1000) * prices.elevenLabsUsdPer1kChars * 1_000_000) / 1_000_000 };
}

/** Orçamento de um plano de partes, com as partes já gravadas (reaproveitadas) a custo zero. */
export function quotePodcastParts(parts: readonly PodcastPartPlan[], reusedKeys: ReadonlySet<string>, prices: MediaPrices = mediaPriceTable()) {
  const toRecord = parts.filter((p) => !reusedKeys.has(p.key));
  const totalChars = parts.reduce((n, p) => n + p.chars, 0);
  const cost = estimatePodcastCost(toRecord.reduce((n, p) => n + p.chars, 0), prices);
  return { parts: parts.length, reusedParts: parts.length - toRecord.length, totalChars, chargedChars: cost.chars, estimatedCredits: cost.credits, estimatedUsd: cost.usd };
}
