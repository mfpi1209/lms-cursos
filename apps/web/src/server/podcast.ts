import { Readable } from 'node:stream';
import { courseLessonIds, estimatePodcastSeconds, isPodcastScriptApproved, podcastChars, podcastOf, podcastScriptHash, validatePodcastScript, type CourseDocument } from '@lms/course-schema';
import { DomainError, getDb, learning, podcast, type Database } from '@lms/db';
import { getStorage, PODCAST_MODEL_ID, PODCAST_OUTPUT_FORMAT, PODCAST_REQUEST_MAX_CHARS, quotePodcastParts, splitPodcastParts } from '@lms/media';
import { HttpError, type Viewer } from './viewer';
import { canReadMindMap } from './mind-map';

/**
 * Peças do podcast do curso no servidor web: o que falta para gravar, o plano de partes com o orçamento e a entrega
 * do áudio ao aluno (mesma regra do mapa mental e dos materiais: a própria matrícula e a equipe).
 */

/** Vozes do podcast: A = a voz do curso (ElevenLabs); B = a segunda voz escolhida. */
export function podcastVoicesOf(doc: CourseDocument): { voices: { A: string; B: string } | null; names: { A?: string; B?: string }; missing: string[] } {
  const p = doc.presentation;
  const opts = podcastOf(doc)?.options;
  const missing: string[] = [];
  const a = p.voiceProvider === 'elevenlabs' && p.voiceId ? p.voiceId : null;
  if (!a) missing.push('O curso precisa de uma voz do ElevenLabs no passo "Apresentação": é ela que conduz o podcast.');
  else if (/^sim_/i.test(a)) missing.push('A voz do curso é do catálogo simulado; escolha uma voz real do ElevenLabs no passo "Apresentação".');
  const b = opts?.secondVoice?.voiceId ?? null;
  if (!b) missing.push('Escolha a segunda voz do podcast.');
  else if (a && b === a) missing.push('A segunda voz precisa ser diferente da voz do curso.');
  return { voices: a && b && b !== a ? { A: a, B: b } : null, names: { A: p.voiceName, B: opts?.secondVoice?.voiceName }, missing };
}

export interface PodcastRecordingPlan {
  scriptHash: string;
  voices: { A: string; B: string };
  names: { A?: string; B?: string };
  lines: Array<{ id: string; quem: 'A' | 'B'; texto: string }>;
  parts: ReturnType<typeof splitPodcastParts>;
  totalChars: number;
  estimatedSeconds: number;
  /** avisos de regra que sobraram (não bloqueiam: a pessoa aprovou o roteiro vendo-os) */
  ruleIssues: number;
}

/** Plano da gravação a partir do rascunho: exige podcast ligado, roteiro aprovado e as duas vozes. */
export function podcastRecordingPlan(doc: CourseDocument): PodcastRecordingPlan {
  const p = podcastOf(doc);
  if (!p?.options.enabled) throw new DomainError('VALIDATION', 'O podcast está desligado neste curso. Ligue em "Extras do curso".');
  if (!p.script?.lines.length) throw new DomainError('VALIDATION', 'O podcast ainda não tem roteiro.');
  if (!isPodcastScriptApproved(p.script)) throw new DomainError('VALIDATION', 'Aprove o roteiro antes de gravar: nada é gravado sem roteiro aprovado.');
  const v = podcastVoicesOf(doc);
  if (!v.voices) throw new DomainError('VALIDATION', v.missing.join(' '));
  const lines = p.script.lines.filter((l) => l.texto.trim()).map((l) => ({ id: l.id, quem: l.quem, texto: l.texto.trim() }));
  const parts = splitPodcastParts(lines, v.voices, { modelId: PODCAST_MODEL_ID });
  const over = parts.find((x) => x.chars > PODCAST_REQUEST_MAX_CHARS);
  if (over) throw new DomainError('VALIDATION', `Uma sequência de falas da mesma voz passa de ${PODCAST_REQUEST_MAX_CHARS} caracteres; divida as falas antes de gravar.`);
  const totalChars = podcastChars(lines);
  const ruleIssues = validatePodcastScript(p.script, { lessonIds: courseLessonIds(doc), length: p.options.length, modules: doc.modules }).length;
  return { scriptHash: podcastScriptHash(p.script.lines), voices: v.voices, names: v.names, lines, parts, totalChars, estimatedSeconds: estimatePodcastSeconds(totalChars), ruleIssues };
}

/** Orçamento: partes já gravadas no workspace (mesma chave) custam zero. */
export async function podcastQuote(db: Database, workspaceId: string, plan: PodcastRecordingPlan, simulated: boolean) {
  const reuse = await podcast.reusablePodcastParts(db, { workspaceId, keys: plan.parts.map((p) => p.key), simulated });
  const q = quotePodcastParts(plan.parts, new Set(reuse.keys()));
  return { ...q, reuse, estimatedSeconds: plan.estimatedSeconds, modelId: PODCAST_MODEL_ID, outputFormat: PODCAST_OUTPUT_FORMAT };
}

/** Matrícula com a versão do curso, para quem pode ouvir o podcast (mesma regra do mapa mental); senão 404. */
export async function requirePodcastListener(viewer: Viewer, enrollmentId: string) {
  const enr = await learning.getEnrollmentWithVersion(getDb(), enrollmentId);
  if (!enr || !canReadMindMap(viewer, enr)) throw new HttpError(404, 'Matrícula não encontrada');
  return enr;
}

/** Nome do MP3 baixado: "podcast-" + título do curso sem acentos. */
export function podcastFileName(title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return `podcast${slug ? `-${slug}` : ''}.mp3`;
}

/** Entrega um MP3 do storage com Range (o player busca a posição) ou inteiro; `download` = anexo. */
export async function streamAudioAsset(req: Request, asset: { storageProvider: string; storageKey: string; mimeType: string }, opts: { fileName: string; download: boolean }): Promise<Response> {
  const storage = await getStorage();
  if (storage.provider !== asset.storageProvider) throw new HttpError(500, 'Storage do áudio indisponível neste ambiente');
  const info = await storage.head(asset.storageKey);
  if (!info) throw new HttpError(404, 'Arquivo não encontrado no storage');
  const size = info.sizeBytes;
  const headers = new Headers({
    'content-type': asset.mimeType || 'audio/mpeg',
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=3600',
    'x-content-type-options': 'nosniff',
    'content-disposition': `${opts.download ? 'attachment' : 'inline'}; filename="${opts.fileName}"`,
  });
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
  if (m) {
    let start = m[1] ? Number(m[1]) : NaN;
    let end = m[2] ? Number(m[2]) : size - 1;
    if (Number.isNaN(start)) {
      start = Math.max(0, size - Number(m[2]));
      end = size - 1;
    }
    if (start >= size || end < start) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    end = Math.min(end, size - 1);
    headers.set('content-range', `bytes ${start}-${end}/${size}`);
    headers.set('content-length', String(end - start + 1));
    return new Response(Readable.toWeb(storage.getStream(asset.storageKey, { start, end })) as ReadableStream, { status: 206, headers });
  }
  headers.set('content-length', String(size));
  return new Response(Readable.toWeb(storage.getStream(asset.storageKey)) as ReadableStream, { status: 200, headers });
}
