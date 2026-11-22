import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DomainError, presenterCaptures, schema, type Database } from '@lms/db';
import { ALLOWED_MEDIA, MAX_REFERENCE_BASE64_BYTES, MAX_UPLOAD_BYTES, sniffMime, type StorageAdapter } from '@lms/media';
import { PRESENTER_CONSENT_TERM, presenterConsentText } from '@/lib/legal/presenter-consent';
import { ProbeUnavailableError, type MediaProber } from './media-probe';

/**
 * Captura de apresentador REAL (/estudio/modelos › "Apresentador real"): fotos do rosto + amostra de voz + termo de
 * autorização. Este módulo só CONFERE e GUARDA: nenhum fornecedor é chamado e nada é cobrado. O estado final é
 * `awaiting_generation`; gerar o avatar (HeyGen) e clonar a voz (ElevenLabs) é o passo seguinte
 * (`docs/apresentador-real-proximo-passo.md`).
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
/** teto do corpo inteiro (6 fotos + voz + campos), conferido pelo `content-length` antes de ler */
export const CAPTURE_REQUEST_MAX_BYTES = LIMITS.photosMax * CAPTURE_PHOTO_MAX_BYTES + CAPTURE_VOICE_MAX_BYTES + 1024 * 1024;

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
}

/** Formato pelos bytes, até 10 MB, só áudio, e duração MEDIDA entre 10 s e 2 min. */
export async function checkCaptureVoice(bytes: Uint8Array, prober: MediaProber): Promise<CheckedVoice> {
  if (bytes.byteLength === 0) invalid('A amostra de voz está vazia.');
  if (bytes.byteLength > CAPTURE_VOICE_MAX_BYTES) invalid(`A amostra de voz passa de ${mb(CAPTURE_VOICE_MAX_BYTES)}.`);
  const sniffed = sniffMime(bytes.subarray(0, 32));
  const type = sniffed ? VOICE_TYPES[sniffed] : undefined;
  if (!type) invalid('Formato de áudio não aceito. Use MP3, WAV, OGG, M4A ou a gravação feita nesta tela.');
  const p = await probing(() => prober.audio(bytes, type.ext, LIMITS.voiceMaxSeconds));
  if (p.hasVideo) invalid('O arquivo enviado é um vídeo. Envie só o áudio da voz.');
  if (!p.hasAudio || !(p.seconds > 0)) invalid('Não foi possível ler o áudio deste arquivo. Grave de novo ou envie outro arquivo.');
  if (p.seconds < LIMITS.voiceMinSeconds) invalid(`A amostra de voz tem ${Math.floor(p.seconds)} s. Precisa de ao menos ${LIMITS.voiceMinSeconds} s.`);
  if (p.seconds > LIMITS.voiceMaxSeconds) invalid(`A amostra de voz passa de ${LIMITS.voiceMaxSeconds / 60} minutos. Envie um trecho mais curto.`);
  return { mime: type.mime, ext: type.ext, durationSeconds: Math.round(p.seconds * 10) / 10 };
}

const FieldsSchema = z.object({
  name: z.string().trim().min(2, 'Diga o nome do apresentador.').max(LIMITS.nameMax),
  consentName: z.string().trim().min(LIMITS.consentNameMin, 'Informe o nome completo de quem autoriza.').max(LIMITS.consentNameMax),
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
  voice: { bytes: Uint8Array; originalName?: string } | null;
}

/** Lê o multipart da tela: `photo` (repetido) alinhado com `pose` (repetido), `voice` e os campos de texto. */
export async function readCaptureForm(form: FormData): Promise<CaptureUpload> {
  const text = (k: string) => (typeof form.get(k) === 'string' ? String(form.get(k)) : '');
  const files = form.getAll('photo').filter((f): f is File => f instanceof File);
  const poses = form.getAll('pose').map(String);
  const voice = form.get('voice');
  return {
    name: text('name'),
    consentName: text('consentName'),
    consentMode: text('consentMode'),
    consentAccepted: text('consentAccepted') === 'true',
    termVersion: text('termVersion'),
    // o limite de quantidade é conferido antes de ler os bytes (`saveCapture`); aqui só não lê além do dobro do teto
    photos: await Promise.all(files.slice(0, LIMITS.photosMax * 2).map(async (f, i) => ({ bytes: new Uint8Array(await f.arrayBuffer()), pose: poses[i] ?? 'extra', originalName: f.name }))),
    voice: voice instanceof File ? { bytes: new Uint8Array(await voice.arrayBuffer()), originalName: voice.name } : null,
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

  // 3) voz
  if (!upload.voice) invalid('Falta a amostra de voz (grave ou envie um arquivo).');
  const voice = await checkCaptureVoice(upload.voice.bytes, deps.prober);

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
    const voiceKey = `${prefix}/voz.${voice.ext}`;
    await deps.storage.putObject(voiceKey, upload.voice.bytes, voice.mime);
    written.push(voiceKey);
    return await presenterCaptures.createCapture(deps.db, {
      id,
      workspaceId: actor.workspaceId,
      registeredBy: actor.userId,
      name: fields.name,
      photos: photoFiles,
      voice: { mimeType: voice.mime, sizeBytes: upload.voice.bytes.byteLength, storageProvider: deps.storage.provider, storageKey: voiceKey, sha256: sha256(upload.voice.bytes), durationSeconds: voice.durationSeconds, originalName: upload.voice.originalName },
      consent: { accepted: true, name: fields.consentName, mode: fields.consentMode, termVersion: PRESENTER_CONSENT_TERM.version, termSha256: createHash('sha256').update(presenterConsentText()).digest('hex') },
    });
  } catch (e) {
    await Promise.all(written.map((k) => deps.storage.deleteObject(k).catch(() => undefined)));
    throw e;
  }
}

/**
 * Exclusão a pedido: primeiro os OBJETOS no storage, depois as linhas (captura, autorização e assets). Se o storage
 * falhar no meio, o registro continua na tela para tentar de novo; o contrário deixaria rosto e voz guardados sem
 * nenhum registro apontando para eles.
 */
export async function removeCapture(deps: Pick<CaptureDeps, 'db' | 'storage'>, actor: { workspaceId: string; userId: string }, captureId: string): Promise<{ deletedFiles: number }> {
  const files = await presenterCaptures.captureFiles(deps.db, actor.workspaceId, captureId);
  if (files.some((f) => f.storageProvider !== deps.storage.provider)) throw new DomainError('CONFLICT', 'Os arquivos deste apresentador estão em outro storage, indisponível neste ambiente. Nada foi apagado.');
  for (const f of files) await deps.storage.deleteObject(f.storageKey);
  await presenterCaptures.deleteCapture(deps.db, { workspaceId: actor.workspaceId, captureId, actorId: actor.userId });
  return { deletedFiles: files.length };
}

export interface CaptureDto {
  id: string;
  name: string;
  status: schema.PresenterCaptureStatus;
  photos: Array<{ pose: schema.PresenterCapturePose; url: string }>;
  voiceUrl: string;
  voiceDurationSeconds: number;
  consentName: string;
  consentMode: schema.PresenterConsentMode;
  consentAt: string;
  consentTermVersion: string;
  registeredByName: string | null;
  createdAt: string;
}

/** O que a tela recebe: endereços dos arquivos pela rota de assets (que só entrega a quem edita). */
export function captureDto(c: presenterCaptures.CaptureView): CaptureDto {
  return {
    id: c.id,
    name: c.name,
    status: c.status,
    photos: c.photos.map((p) => ({ pose: p.pose, url: `/api/assets/${p.assetId}` })),
    voiceUrl: `/api/assets/${c.voiceAssetId}`,
    voiceDurationSeconds: c.voiceDurationSeconds,
    consentName: c.consentName,
    consentMode: c.consentMode,
    consentAt: c.consentAt,
    consentTermVersion: c.consentTermVersion,
    registeredByName: c.registeredByName,
    createdAt: c.createdAt,
  };
}
