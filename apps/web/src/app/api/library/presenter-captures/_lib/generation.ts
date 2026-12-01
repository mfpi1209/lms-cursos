import { NextResponse } from 'next/server';
import type { Database } from '@lms/db';
import { ElevenLabsAdapter, ElevenLabsError, getStorage, SimulatedVoiceCloner, type VoiceCloner } from '@lms/media';
import { getMediaConfig } from '@/server/media';
import { ffmpegConverter } from '@/server/media-probe';
import { studioAsset } from '@/server/new-instructor';
import type { GenerationDeps, GenerationProviders } from '@/server/presenter-generation';
import { portraitSaver } from '@/server/presenter-portraits';
import { mediaBudgetCheck } from '@/server/spend';
import { HttpError } from '@/server/viewer';
import { errorResponse, getLooksProvider, lookRateLimiter, looksError, referenceImageFromAsset } from '../../../media/looks/_lib/looks';
import { RateLimited } from '../../instructors/_lib/instructors';

/** Pasta privada (_lib): não é rota. Fornecedores e dependências da geração do apresentador real. */

export const CAPTURE_ID_RE = /^pcap_[0-9a-z]{8,40}$/;

export async function captureIdOf(ctx: { params: Promise<{ captureId: string }> }): Promise<string> {
  const { captureId } = await ctx.params;
  if (!CAPTURE_ID_RE.test(captureId)) throw new HttpError(400, 'Identificador inválido');
  return captureId;
}

/**
 * Os dois fornecedores no mesmo modo: demonstração (nada sai do servidor) ou real (HeyGen + ElevenLabs). O modo real
 * exige as duas chaves; quem decide o modo é a configuração de mídia (`ALLOW_PAID_PROVIDERS`, `MEDIA_SIMULATION`),
 * que este arquivo só lê.
 */
export function getGenerationProviders(): GenerationProviders | { unavailable: string } {
  const looks = getLooksProvider();
  if (looks.kind === 'unavailable') return { unavailable: 'HeyGen não configurado: defina HEYGEN_API_KEY ou ative o modo de demonstração.' };
  if (looks.kind === 'simulated') return { simulated: true, looks: looks.generator, voices: new SimulatedVoiceCloner() };
  const key = getMediaConfig().elevenLabsApiKey;
  if (!key) return { unavailable: 'ElevenLabs não configurado: defina ELEVENLABS_API_KEY para clonar a voz. Nada foi enviado.' };
  const eleven = new ElevenLabsAdapter(key);
  const voices: VoiceCloner = {
    simulated: false,
    findVoiceIdByName: (name) => eleven.findVoiceIdByName(name),
    cloneVoice: (input) => eleven.cloneVoice(input),
    deleteVoice: (id) => eleven.deleteVoice(id),
  };
  return { simulated: false, looks: looks.generator, voices };
}

export function providersUnavailable(message: string): NextResponse {
  return errorResponse(503, 'PROVIDER_UNAVAILABLE', message);
}

export function generationDeps(db: Database, workspaceId: string, providers: GenerationProviders, brakeKey: string): GenerationDeps {
  return {
    ...providers,
    db,
    readAsset: async (asset) => {
      const storage = await getStorage();
      if (storage.provider !== asset.storageProvider) throw new HttpError(500, 'Os arquivos deste apresentador estão em outro storage, indisponível neste ambiente.');
      const chunks: Buffer[] = [];
      for await (const c of storage.getStream(asset.storageKey)) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      return new Uint8Array(Buffer.concat(chunks));
    },
    converter: ffmpegConverter,
    referenceImageFor: async (assetId) => referenceImageFromAsset(await studioAsset(db, workspaceId, assetId)),
    // mesmo freio por processo dos novos ângulos e do instrutor novo (6 pedidos pagos/h por workspace)
    wouldSpend: (phase) => {
      if (providers.simulated) return;
      const slot = lookRateLimiter.take(workspaceId, `capture:${brakeKey}:${phase}`);
      if (!slot.ok) throw new RateLimited(slot.retryAfterSeconds);
    },
    budgetCheck: (addUsd) => mediaBudgetCheck(workspaceId, addUsd),
    // retrato do avatar guardado na plataforma ao terminar (nunca o link do HeyGen)
    savePortrait: portraitSaver(db),
  };
}

/** ElevenLabsError -> resposta em pt-BR (a mensagem do fornecedor vai só em details; nunca a chave). */
function elevenLabsErrorResponse(e: ElevenLabsError): NextResponse {
  const details = { provider: 'elevenlabs', providerStatus: e.status, providerMessage: e.message.slice(0, 400) };
  switch (true) {
    case e.status === 401:
      return errorResponse(502, 'PROVIDER_AUTH', 'A chave do ElevenLabs é inválida ou expirou. Verifique a configuração.', {}, details);
    case e.status === 402 || e.status === 403:
      return errorResponse(403, 'PROVIDER_FORBIDDEN', 'O ElevenLabs não permitiu clonar a voz nesta conta: o plano pode não incluir clonagem ou não há vaga de voz. O avatar já gerado continua guardado.', {}, details);
    case e.status === 400 || e.status === 422:
      return errorResponse(422, 'PROVIDER_REJECTED', 'O ElevenLabs recusou a amostra de voz. O avatar já gerado continua guardado.', {}, details);
    case e.status === 429:
      return errorResponse(429, 'PROVIDER_RATE_LIMIT', 'O ElevenLabs está limitando as requisições. Tente de novo em instantes.', {}, details);
    case e.status === 200:
      return errorResponse(502, 'PROVIDER_ERROR', 'O ElevenLabs respondeu de um jeito inesperado depois de receber a amostra. Confira as vozes da conta antes de continuar.', {}, details);
    default:
      return errorResponse(502, 'PROVIDER_ERROR', 'O ElevenLabs está indisponível no momento. Tente de novo mais tarde.', {}, details);
  }
}

export function generationError(e: unknown): NextResponse {
  if (e instanceof RateLimited) {
    return NextResponse.json({ error: { code: 'RATE_LIMIT', message: 'Limite de gerações por hora neste workspace. Tente de novo mais tarde; nada foi pedido.' } }, { status: 429, headers: { 'Retry-After': String(e.retryAfterSeconds) } });
  }
  if (e instanceof ElevenLabsError) return elevenLabsErrorResponse(e);
  return looksError(e);
}
