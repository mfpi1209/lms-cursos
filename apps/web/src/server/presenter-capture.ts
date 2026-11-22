import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DomainError, presenterCaptures, schema, type Database } from '@lms/db';
import { ALLOWED_MEDIA, MAX_REFERENCE_BASE64_BYTES, MAX_UPLOAD_BYTES, sniffMime, type StorageAdapter } from '@lms/media';
import { PRESENTER_CONSENT_TERM, presenterConsentText } from '@/lib/legal/presenter-consent';
import { ProbeUnavailableError, type MediaProber } from './media-probe';
import { removeGeneration, type GenerationProviders } from './presenter-generation';

/**
 * Captura de apresentador REAL (/estudio/modelos › "Apresentador real"): fotos do rosto + até 3 gravações de voz + termo de
 * autorização. Este módulo só CONFERE e GUARDA: nenhum fornecedor é chamado e nada é cobrado. O estado final é
 * `awaiting_generation`; gerar o avatar (HeyGen) e clonar a voz (ElevenLabs) é outro passo, aprovado à parte
 * (`presenter-generation.ts`). A exclusão passa por lá para apagar também o que existe no fornecedor.
 *
 * Ordem das conferências: autorização primeiro (sem aceite, os arquivos nem são abertos), depois fotos, depois voz.
 * Só então os arquivos vão para o storage e a linha é gravada; se a gravação falhar, os arquivos já enviados são apagados.
 */

const LIMITS = schema.PRESENTER_CAPTURE_LIMITS;

/**
 * Foto: o menor entre o limite de imagem do estúdio (10 MB) e o da imagem de referência do HeyGen em base64 (5 MB),
 * para toda foto guardada servir de referência no passo seguinte sem reprocessar.
 */
export const CAPTURE_PHOTO_MAX_BYTES = Math.min(MAX_UPLOAD_BYTES.image, MAX_REFERENCE_BASE64_BYTES);
export const CAPTURE_PHOTO_MIN_SIDE = 480;
export const CAPTURE_VOICE_MAX_BYTES = 10 * 1024 * 1024;
/** teto do corpo inteiro (6 fotos + 3 gravações de voz + campos), conferido pelo `content-length` antes de ler */
export const CAPTURE_REQUEST_MAX_BYTES = LIMITS.photosMax * CAPTURE_PHOTO_MAX_BYTES + LIMITS.voiceTakesMax * CAPTURE_VOICE_MAX_BYTES + 1024 * 1024;
/** abaixo disto (RMS em dBFS) a gravação está quase muda: o microfone estava longe ou desligado */
export const CAPTURE_VOICE_MIN_RMS_DB = -50;

const PHOTO_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
/**
 * Áudio aceito, pelo que os primeiros bytes dizem. WebM e MP4 são contêineres que `sniffMime` chama de vídeo: aqui
 * valem só quando o arquivo tem áudio e nenhuma faixa de vídeo (é o que o gravador do navegador produz).
 */
const VOICE_TYPES: Record<string, { mime: string; ext: string }> = {
  'audio/mpeg': { mime: 'audio/mpeg', ext: ALLOWED_MEDIA['audio/mpeg']!.ext },
  'audio/wav': { mime: 'audio/wav', ext: ALLOWED_MEDIA['audio/wav']!.ext },
  'audio/ogg': { mime: 'audio/ogg', ext: ALLOWED_MEDIA['audio/ogg']!.ext },
  'video/webm': { mime: 'audio/webm', ext: 'webm' },
  'video/mp4': { mime: 'audio/mp4', ext: 'm4a' },
};

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

function invalid(message: string): never {
  throw new DomainError('VALIDATION', message);
}

async function probing<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    // sem ffmpeg não há como conferir: recusa em vez de aceitar sem olhar
    if (e instanceof ProbeUnavailableError) throw new DomainError('CONFLICT', 'O servidor não conseguiu conferir os arquivos (ffmpeg indisponível). Nada foi salvo; avise quem cuida do servidor.');
    throw e;
  }
}

export interface CheckedPhoto {
  mime: string;
  ext: string;
  width: number;
  height: number;
}

/** Tipo pelos bytes (JPEG, PNG ou WebP), tamanho e se abre como imagem com lado mínimo. `label` = "Foto 2". */
export async function checkCapturePhoto(bytes: Uint8Array, prober: MediaProber, label = 'A foto'): Promise<CheckedPhoto> {
  if (bytes.byteLength === 0) invalid(`${label} está vazia.`);
  if (bytes.byteLength > CAPTURE_PHOTO_MAX_BYTES) invalid(`${label} passa de ${mb(CAPTURE_PHOTO_MAX_BYTES)}.`);
  const mime = sniffMime(bytes.subarray(0, 32));
  const ext = mime ? PHOTO_TYPES[mime] : undefined;
  if (!mime || !ext) invalid(`${label} não é JPEG, PNG nem WebP.`);
  const dim = await probing(() => prober.image(bytes, ext));
  if (!dim) invalid(`${label} não abre como imagem. Envie outro arquivo.`);
  if (Math.min(dim.width, dim.height) < CAPTURE_PHOTO_MIN_SIDE) invalid(`${label} é pequena demais (${dim.width}×${dim.height}). O lado menor precisa ter ao menos ${CAPTURE_PHOTO_MIN_SIDE} px.`);
  return { mime, ext, width: dim.width, height: dim.height };
}

export interface CheckedVoice {
  mime: string;
  ext: string;
  durationSeconds: number;
  /** volume médio e pico em dBFS, medidos no servidor (null se o medidor não conseguiu) */
  rmsDb: number | null;
  peakDb: number | null;
}

/**
 * Uma gravação: formato pelos bytes, até 10 MB, só áudio, duração MEDIDA entre 10 s e 2 min e volume audível.
 * `label` = "A gravação 2".
 */
export async function checkCaptureVoice(bytes: Uint8Array, prober: MediaProber, label = 'A gravação de voz'): Promise<CheckedVoice> {
  if (bytes.byteLength === 0) invalid(`${label} está vazia.`);
  if (bytes.byteLength > CAPTURE_VOICE_MAX_BYTES) invalid(`${label} passa de ${mb(CAPTURE_VOICE_MAX_BYTES)}.`);
  const sniffed = sniffMime(bytes.subarray(0, 32));
  const type = sniffed ? VOICE_TYPES[sniffed] : undefined;
  if (!type) invalid(`${label}: formato de áudio não aceito. Use MP3, WAV, OGG, M4A ou a gravação feita nesta tela.`);
  const p = await probing(() => prober.audio(bytes, type.ext, LIMITS.voiceMaxSeconds));
  if (p.hasVideo) invalid(`${label} é um vídeo. Envie só o áudio da voz.`);
  if (!p.hasAudio || !(p.seconds > 0)) invalid(`Não foi possível ler o áudio ${label.replace(/^A /, 'da ')}. Grave de novo ou envie outro arquivo.`);
  if (p.seconds < LIMITS.voiceMinSeconds) invalid(`${label} tem ${Math.floor(p.seconds)} s. Precisa de ao menos ${LIMITS.voiceMinSeconds} s.`);
  if (p.seconds > LIMITS.voiceMaxSeconds) invalid(`${label} passa de ${LIMITS.voiceMaxSeconds / 60} minutos. Envie um trecho mais curto.`);
  const rmsDb = p.rmsDb ?? null;
  const peakDb = p.peakDb ?? null;
  if (rmsDb !== null && rmsDb < CAPTURE_VOICE_MIN_RMS_DB) invalid(`${label} está quase muda. Grave de novo mais perto do microfone.`);
  return { mime: type.mime, ext: type.ext, durationSeconds: Math.round(p.seconds * 10) / 10, rmsDb, peakDb };
}

const FieldsSchema = z.object({
  name: z.string().trim().min(2, 'Diga o nome do apresentador.').max(LIMITS.nameMax),
  // nome COMPLETO (nome e sobrenome): é a identificação de quem autorizou no registro
  consentName: z.string().trim().min(LIMITS.consentNameMin, 'Informe o nome completo de quem autoriza.').max(LIMITS.consentNameMax).regex(/\S\s+\S/, 'Informe o nome completo de quem autoriza (nome e sobrenome).'),
  consentMode: z.enum(schema.PRESENTER_CONSENT_MODES, { message: 'Diga se quem registra é a própria pessoa ou alguém em nome dela.' }),
  termVersion: z.string().trim().min(1).max(60),
});

export interface CaptureUpload {
  name: string;
  consentName: string;
  consentMode: string;
  consentAccepted: boolean;
  termVersion: string;
  photos: Array<{ bytes: Uint8Array; pose: string; originalName?: string }>;
  /** gravações de voz na ordem da tela; `take` ainda não conferido */
  voices: Array<{ bytes: Uint8Array; take: string; originalName?: string }>;
}

/**
 * Lê o multipart da tela: `photo` (repetido) alinhado com `pose` (repetido), `voice` (repetido) alinhado com
 * `voiceTake` (repetido; sem ele vale a ordem abertura, explicação, perguntas) e os campos de texto.
 */
export async function readCaptureForm(form: FormData): Promise<CaptureUpload> {
  const text = (k: string) => (typeof form.get(k) === 'string' ? String(form.get(k)) : '');
  const files = form.getAll('photo').filter((f): f is File => f instanceof File);
  const poses = form.getAll('pose').map(String);
  const voiceFiles = form.getAll('voice').filter((f): f is File => f instanceof File);
  const takes = form.getAll('voiceTake').map(String);
  return {
    name: text('name'),
    consentName: text('consentName'),
    consentMode: text('consentMode'),
    consentAccepted: text('consentAccepted') === 'true',
    termVersion: text('termVersion'),
    // o limite de quantidade é conferido antes de ler os bytes (`saveCapture`); aqui só não lê além do dobro do teto
    photos: await Promise.all(files.slice(0, LIMITS.photosMax * 2).map(async (f, i) => ({ bytes: new Uint8Array(await f.arrayBuffer()), pose: poses[i] ?? 'extra', originalName: f.name }))),
    voices: await Promise.all(
      voiceFiles.slice(0, LIMITS.voiceTakesMax * 2).map(async (f, i) => ({ bytes: new Uint8Array(await f.arrayBuffer()), take: takes[i] ?? schema.PRESENTER_VOICE_TAKES[i] ?? '', originalName: f.name })),
    ),
  };
}

export interface CaptureDeps {
  db: Database;
  storage: StorageAdapter;
  prober: MediaProber;
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Confere tudo e grava a captura (estado `awaiting_generation`). Nenhum fornecedor é chamado. */
export async function saveCapture(deps: CaptureDeps, actor: { workspaceId: string; userId: string }, upload: CaptureUpload): Promise<presenterCaptures.CaptureView> {
  // 1) autorização: sem aceite, ou com aceite sobre um texto que não é o atual, nada é aberto nem guardado
  if (upload.consentAccepted !== true) invalid('Sem a autorização da pessoa não é possível salvar as fotos e a voz.');
  if (upload.termVersion.trim() !== PRESENTER_CONSENT_TERM.version) throw new DomainError('CONFLICT', 'O texto do termo de autorização mudou. Recarregue a página, leia de novo e confirme.');
  const parsed = FieldsSchema.safeParse(upload);
  if (!parsed.success) invalid(parsed.error.issues[0]?.message ?? 'Dados inválidos');
  const fields = parsed.data;

  // 2) fotos
  if (upload.photos.length < LIMITS.photosMin || upload.photos.length > LIMITS.photosMax) invalid(`Envie de ${LIMITS.photosMin} a ${LIMITS.photosMax} fotos (chegaram ${upload.photos.length}).`);
  const poses = upload.photos.map((p) => p.pose);
  if (poses.some((p) => !(schema.PRESENTER_CAPTURE_POSES as readonly string[]).includes(p))) invalid('Pose de foto desconhecida.');
  const fixed = poses.filter((p) => p !== 'extra');
  if (new Set(fixed).size !== fixed.length) invalid('Cada pose aparece uma vez só.');
  const photos: Array<CheckedPhoto & { bytes: Uint8Array; sha256: string; pose: schema.PresenterCapturePose; originalName?: string }> = [];
  for (const [i, p] of upload.photos.entries()) {
    const checked = await checkCapturePhoto(p.bytes, deps.prober, `A foto ${i + 1}`);
    const hash = sha256(p.bytes);
    const same = photos.findIndex((x) => x.sha256 === hash);
    if (same >= 0) invalid(`A foto ${i + 1} é igual à foto ${same + 1}. Envie ângulos diferentes.`);
    photos.push({ ...checked, bytes: p.bytes, sha256: hash, pose: p.pose as schema.PresenterCapturePose, originalName: p.originalName });
  }

  // 3) voz: de 1 a 3 gravações, um tipo de frase cada, conferidas uma a uma e somando até 3 min
  if (!upload.voices.length) invalid('Falta a gravação de voz (grave ou envie um arquivo).');
  if (upload.voices.length > LIMITS.voiceTakesMax) invalid(`Envie de 1 a ${LIMITS.voiceTakesMax} gravações de voz (chegaram ${upload.voices.length}).`);
  const takes = upload.voices.map((v) => v.take);
  if (takes.some((k) => !(schema.PRESENTER_VOICE_TAKES as readonly string[]).includes(k))) invalid('Gravação de voz desconhecida.');
  if (new Set(takes).size !== takes.length) invalid('Cada gravação de voz aparece uma vez só.');
  const voices: Array<CheckedVoice & { bytes: Uint8Array; sha256: string; take: schema.PresenterVoiceTake; originalName?: string }> = [];
  for (const [i, v] of upload.voices.entries()) {
    const checked = await checkCaptureVoice(v.bytes, deps.prober, upload.voices.length === 1 ? 'A gravação de voz' : `A gravação ${i + 1}`);
    const hash = sha256(v.bytes);
    const same = voices.findIndex((x) => x.sha256 === hash);
    if (same >= 0) invalid(`A gravação ${i + 1} é igual à gravação ${same + 1}. Grave cada trecho separadamente.`);
    voices.push({ ...checked, bytes: v.bytes, sha256: hash, take: v.take as schema.PresenterVoiceTake, originalName: v.originalName });
  }
  const totalSeconds = voices.reduce((n, v) => n + v.durationSeconds, 0);
  if (totalSeconds > LIMITS.voiceTotalMaxSeconds) invalid(`As gravações somadas têm ${Math.round(totalSeconds)} s; o máximo é ${LIMITS.voiceTotalMaxSeconds / 60} minutos. Encurte uma delas.`);

  // 4) guarda: pasta própria da captura (nunca a pasta por sha256 da mídia comum, que é compartilhada entre assets)
  const id = presenterCaptures.newCaptureId();
  const prefix = `${actor.workspaceId}/presenter-captures/${id}`;
  const written: string[] = [];
  try {
    const photoFiles = [];
    for (const [i, p] of photos.entries()) {
      const key = `${prefix}/foto-${i + 1}-${p.pose}.${p.ext}`;
      await deps.storage.putObject(key, p.bytes, p.mime);
      written.push(key);
      photoFiles.push({ pose: p.pose, mimeType: p.mime, sizeBytes: p.bytes.byteLength, storageProvider: deps.storage.provider, storageKey: key, sha256: p.sha256, originalName: p.originalName });
    }
    const voiceFiles = [];
    for (const [i, v] of voices.entries()) {
      const key = `${prefix}/voz-${i + 1}-${v.take}.${v.ext}`;
      await deps.storage.putObject(key, v.bytes, v.mime);
      written.push(key);
      voiceFiles.push({ take: v.take, mimeType: v.mime, sizeBytes: v.bytes.byteLength, storageProvider: deps.storage.provider, storageKey: key, sha256: v.sha256, durationSeconds: v.durationSeconds, originalName: v.originalName });
    }
    return await presenterCaptures.createCapture(deps.db, {
      id,
      workspaceId: actor.workspaceId,
      registeredBy: actor.userId,
      name: fields.name,
      photos: photoFiles,
      voices: voiceFiles,
      consent: { accepted: true, name: fields.consentName, mode: fields.consentMode, termVersion: PRESENTER_CONSENT_TERM.version, termSha256: createHash('sha256').update(presenterConsentText()).digest('hex') },
    });
  } catch (e) {
    await Promise.all(written.map((k) => deps.storage.deleteObject(k).catch(() => undefined)));
    throw e;
  }
}

/**
 * Exclusão a pedido. Ordem: (1) se há avatar ou voz num fornecedor, apaga LÁ primeiro e tira o instrutor e o kit da
 * biblioteca (e os retratos do avatar guardados aqui); (2) os OBJETOS no storage (fotos, voz e retratos que sobrarem); (3) as linhas (captura, autorização e assets). Se um passo falhar, o registro
 * continua na tela para tentar de novo; o contrário deixaria rosto e voz guardados, aqui ou no fornecedor, sem nenhum
 * registro apontando para eles.
 */
export async function removeCapture(deps: Pick<CaptureDeps, 'db' | 'storage'> & { providers?: GenerationProviders | null }, actor: { workspaceId: string; userId: string }, captureId: string): Promise<{ deletedFiles: number; providers: { heygen: boolean; elevenlabs: boolean } }> {
  const capture = await presenterCaptures.getCapture(deps.db, actor.workspaceId, captureId);
  if (!capture) throw new DomainError('NOT_FOUND', 'Apresentador não encontrado');
  let providers = { heygen: false, elevenlabs: false };
  if (schema.captureHasProviderArtifacts(capture.generation)) {
    const r = await removeGeneration({ db: deps.db, providers: deps.providers ?? null, storage: deps.storage }, actor, captureId);
    providers = { heygen: r.heygen, elevenlabs: r.elevenlabs };
  }
  const files = await presenterCaptures.captureFiles(deps.db, actor.workspaceId, captureId);
  if (files.some((f) => f.storageProvider !== deps.storage.provider)) throw new DomainError('CONFLICT', 'Os arquivos deste apresentador estão em outro storage, indisponível neste ambiente. Nada foi apagado.');
  for (const f of files) await deps.storage.deleteObject(f.storageKey);
  await presenterCaptures.deleteCapture(deps.db, { workspaceId: actor.workspaceId, captureId, actorId: actor.userId });
  return { deletedFiles: files.length, providers };
}

export interface CaptureDto {
  id: string;
  name: string;
  status: schema.PresenterCaptureStatus;
  photos: Array<{ pose: schema.PresenterCapturePose; url: string }>;
  /** gravações de voz na ordem; `url` pela rota de assets */
  voices: Array<{ take: schema.PresenterVoiceTake; url: string; durationSeconds: number }>;
  /** soma das gravações */
  voiceDurationSeconds: number;
  consentName: string;
  consentMode: schema.PresenterConsentMode;
  consentAt: string;
  consentTermVersion: string;
  registeredByName: string | null;
  createdAt: string;
  /** a geração do avatar e da voz já foi aprovada alguma vez (há o que ver na página do apresentador) */
  hasGeneration: boolean;
  simulated: boolean;
}

/** O que a tela recebe: endereços dos arquivos pela rota de assets (que só entrega a quem edita). */
export function captureDto(c: presenterCaptures.CaptureView): CaptureDto {
  return {
    id: c.id,
    name: c.name,
    status: c.status,
    photos: c.photos.map((p) => ({ pose: p.pose, url: `/api/assets/${p.assetId}` })),
    voices: c.voiceTakes.map((v) => ({ take: v.take, url: `/api/assets/${v.assetId}`, durationSeconds: v.durationSeconds })),
    voiceDurationSeconds: c.voiceDurationSeconds,
    consentName: c.consentName,
    consentMode: c.consentMode,
    consentAt: c.consentAt,
    consentTermVersion: c.consentTermVersion,
    registeredByName: c.registeredByName,
    createdAt: c.createdAt,
    hasGeneration: !!c.generation,
    simulated: !!c.generation?.simulated,
  };
}
