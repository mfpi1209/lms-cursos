import {
  PODCAST_VIDEO_RULES,
  PresenterTemplateDataSchema,
  buildPodcastVideoTurns,
  estimatePodcastSeconds,
  isPodcastScriptApproved,
  planPodcastVideoCuts,
  planPodcastVideoTakes,
  podcastChars,
  podcastOf,
  podcastScriptHash,
  podcastScriptState,
  podcastVideoTakeSeconds,
  quotePodcastVideo,
  syntheticPodcastVideoSegments,
  type CourseDocument,
  type PodcastVideoCutStats,
  type PodcastVideoMethod,
  type PodcastVideoWideSource,
} from '@lms/course-schema';
import { DomainError, library, podcastVideo, presenterCaptures, type Database } from '@lms/db';
import { PODCAST_MODEL_ID, PODCAST_OUTPUT_FORMAT, PODCAST_REQUEST_MAX_CHARS, PODCAST_VIDEO_WIDE_SECONDS, podcastVideoPrices, splitPodcastVideoParts } from '@lms/media';
import { z } from 'zod';
import { PROVIDER_SHARING_TERM_VERSIONS } from '@/lib/legal/presenter-consent';

/**
 * Podcast em VÍDEO do curso no servidor web: opções de apresentador a partir da biblioteca, o plano da produção (roteiro
 * aprovado + dupla + formato) e o orçamento. Nada aqui chama fornecedor: as rotas só calculam e gravam a linha da
 * produção; o worker chama ElevenLabs e HeyGen depois da aprovação registrada.
 *
 * As funções puras (sem banco) ficam separadas das que leem o banco, para os testes.
 */

export type PodcastVideoPresenterRef = podcastVideo.PodcastVideoJobInput['presenters']['A'];
export type PodcastVideoJobOptions = podcastVideo.PodcastVideoJobInput['options'];

export interface PodcastVideoLookOption {
  lookId: string;
  label: string;
  previewUrl?: string;
}

export interface PodcastVideoPresenterOption {
  key: string;
  name: string;
  pronoun: 'she' | 'he' | 'they';
  real: boolean;
  captureId?: string;
  voice: { provider: string; voiceId: string; voiceName: string };
  looks: PodcastVideoLookOption[];
  usable: boolean;
  reason?: string;
}

/** Linha da biblioteca (só o que usamos), para as funções puras. */
export interface TemplateRowLike {
  kind: string;
  key: string;
  name: string;
  data: unknown;
  previewAssetId?: string | null;
  archivedAt?: Date | string | null;
}

/* ------------------------------------------------------------------ */
/* Corpo dos pedidos                                                    */
/* ------------------------------------------------------------------ */

const PresenterChoiceSchema = z.object({ key: z.string().min(1).max(80), lookId: z.string().min(1).max(120) });

export const PodcastVideoChoiceSchema = z.object({
  presenters: z.object({ A: PresenterChoiceSchema, B: PresenterChoiceSchema }),
  method: z.enum(['tracks', 'clips']),
  wide: z.enum(['split', 'bank', 'none']),
  options: z.object({
    reactions: z.boolean(),
    aiNotice: z.boolean(),
    titleCard: z.boolean(),
    resolution: z.enum(['720p', '1080p']),
  }),
  rehearsal: z.boolean().default(false),
});
export type PodcastVideoChoice = z.infer<typeof PodcastVideoChoiceSchema>;

/* ------------------------------------------------------------------ */
/* Apresentadores                                                       */
/* ------------------------------------------------------------------ */

/** Opções de apresentador a partir das linhas da biblioteca (puro). Instrutores arquivados ficam de fora. */
export function presenterOptionsFromTemplates(rows: readonly TemplateRowLike[]): PodcastVideoPresenterOption[] {
  const studioNames = new Map<string, string>();
  for (const r of rows) {
    if (r.kind !== 'studio' || r.archivedAt) continue;
    studioNames.set(r.key, r.name || r.key);
  }
  const out: PodcastVideoPresenterOption[] = [];
  for (const r of rows) {
    if (r.kind !== 'presenter' || r.archivedAt) continue;
    const parsed = PresenterTemplateDataSchema.safeParse(r.data);
    if (!parsed.success) continue;
    const d = parsed.data;
    const looks: PodcastVideoLookOption[] = [];
    const seen = new Set<string>();
    const add = (look: PodcastVideoLookOption) => {
      if (!look.lookId || seen.has(look.lookId)) return;
      seen.add(look.lookId);
      looks.push(look);
    };
    const templatePreview = r.previewAssetId ? `/api/assets/${r.previewAssetId}` : d.previewUrl;
    if (d.baseLookId) add({ lookId: d.baseLookId, label: 'Visual base', ...(templatePreview ? { previewUrl: templatePreview } : {}) });
    for (const kit of d.cameraKits) {
      const studio = studioNames.get(kit.studioKey) ?? kit.studioKey;
      for (const cam of kit.cameras) {
        if ((cam.status ?? 'ready') !== 'ready' || !cam.lookId) continue;
        add({ lookId: cam.lookId, label: `${studio}: ${cam.name || cam.id}`, ...(cam.previewUrl ? { previewUrl: cam.previewUrl } : {}) });
      }
    }
    const voice = { provider: d.voice.provider, voiceId: d.voice.voiceId, voiceName: d.voice.voiceName ?? '' };
    let reason: string | undefined;
    if (d.creation && d.creation.status === 'generating') reason = 'Este instrutor ainda está sendo criado.';
    else if (d.creation && d.creation.status === 'failed') reason = 'A criação deste instrutor não terminou.';
    else if (voice.provider !== 'elevenlabs') reason = 'A voz deste instrutor não é do ElevenLabs.';
    else if (/^sim_/i.test(voice.voiceId)) reason = 'A voz deste instrutor é de demonstração.';
    else if (!looks.length) reason = 'Este instrutor ainda não tem nenhum visual pronto.';
    out.push({
      key: r.key,
      name: d.name,
      pronoun: d.pronoun,
      real: !!d.realPerson,
      ...(d.realPerson ? { captureId: d.realPerson.captureId } : {}),
      voice,
      looks,
      usable: !reason,
      ...(reason ? { reason } : {}),
    });
  }
  return out.sort((a, b) => Number(b.usable) - Number(a.usable) || a.name.localeCompare(b.name, 'pt-BR'));
}

/** Instrutores da biblioteca do workspace (não arquivados) como opções de apresentador. */
export async function podcastVideoPresenterOptions(db: Database, workspaceId: string): Promise<PodcastVideoPresenterOption[]> {
  const [presenters, studios] = await Promise.all([library.listTemplates(db, workspaceId, { kind: 'presenter' }), library.listTemplates(db, workspaceId, { kind: 'studio' })]);
  return presenterOptionsFromTemplates([...studios, ...presenters]);
}

/**
 * Aviso "Apresentadores gerados por IA" obrigatório?
 *
 * O termo de autorização assinado hoje pela pessoa real (`lib/legal/presenter-consent.ts`, versões
 * `2026-11-22-rascunho-1` e `-2`) promete: "Os vídeos feitos com o apresentador digital levam o aviso de que os
 * apresentadores são gerados por inteligência artificial". Por isso, com QUALQUER apresentador real no episódio, o
 * servidor força o aviso ligado (no orçamento, na criação e na remontagem). Quando o termo mudar, mude só esta função
 * (por exemplo, olhando a versão do termo de cada captura).
 */
export function podcastVideoRequiresAiNotice(presenters: ReadonlyArray<{ real: boolean }>): boolean {
  return presenters.some((p) => p.real);
}

/**
 * Problema com a autorização de uma captura de pessoa real (puro); null = registrada e válida. Confere: a captura
 * existe no workspace, o nome de quem autorizou e a data do aceite estão registrados, e a versão do termo aceito cobre
 * o envio de rosto e voz aos fornecedores (`PROVIDER_SHARING_TERM_VERSIONS`, a mesma trava da geração do avatar).
 */
export function realPresenterConsentProblem(
  name: string,
  capture: Pick<presenterCaptures.CaptureView, 'consentName' | 'consentAt' | 'consentTermVersion'> | null,
  termVersions: readonly string[] = PROVIDER_SHARING_TERM_VERSIONS,
): string | null {
  if (!capture) return `${name} é uma pessoa real, mas o cadastro dela não foi encontrado. Escolha outro apresentador.`;
  if (!capture.consentName?.trim() || !capture.consentAt) return `${name} é uma pessoa real sem autorização registrada. Nada pode ser produzido com este apresentador.`;
  if (!termVersions.includes(capture.consentTermVersion)) return `A autorização de ${name} foi dada num termo que não cobre o envio a HeyGen e ElevenLabs. Peça um novo aceite antes de produzir.`;
  return null;
}

/** Confere no banco a autorização de cada apresentador real (lança CONFLICT com a mensagem). */
export async function assertRealPresentersAuthorized(db: Database, workspaceId: string, presenters: ReadonlyArray<Pick<PodcastVideoPresenterRef, 'name' | 'real' | 'captureId'>>): Promise<void> {
  for (const p of presenters) {
    if (!p.real) continue;
    const capture = p.captureId ? await presenterCaptures.getCapture(db, workspaceId, p.captureId) : null;
    const problem = realPresenterConsentProblem(p.name, capture);
    if (problem) throw new DomainError('CONFLICT', problem, { reason: 'presenter_consent' });
  }
}

/** Dupla sugerida: A = instrutor com a voz do curso; B = o da segunda voz do podcast, senão o primeiro utilizável. */
export function suggestPodcastVideoPair(options: readonly PodcastVideoPresenterOption[], voices: { course?: string | null; second?: string | null }) {
  const usable = options.filter((o) => o.usable);
  const pick = (o: PodcastVideoPresenterOption | undefined) => (o ? { key: o.key, lookId: o.looks[0]!.lookId } : null);
  const a = (voices.course ? usable.find((o) => o.voice.voiceId === voices.course) : undefined) ?? usable[0];
  const b =
    (voices.second ? usable.find((o) => o.voice.voiceId === voices.second && o.key !== a?.key) : undefined) ??
    usable.find((o) => o.key !== a?.key && o.voice.voiceId !== a?.voice.voiceId);
  return { A: pick(a), B: pick(b) };
}

/* ------------------------------------------------------------------ */
/* Roteiro e plano                                                      */
/* ------------------------------------------------------------------ */

/** Resumo do roteiro do podcast para a tela (sem as falas). */
export function podcastVideoScriptSummary(doc: CourseDocument) {
  const p = podcastOf(doc);
  const lines = (p?.script?.lines ?? []).filter((l) => l.texto.trim());
  const chars = podcastChars(lines);
  return {
    state: podcastScriptState(p),
    hash: lines.length ? podcastScriptHash(p!.script!.lines) : null,
    chars,
    estimatedSeconds: estimatePodcastSeconds(chars),
    titulo: p?.script?.titulo || doc.title,
    pergunta: p?.script?.pergunta?.trim() || null,
    lines: lines.length,
  };
}

export interface PodcastVideoPlan {
  scriptHash: string;
  titulo: string;
  pergunta: string | null;
  lines: Array<{ id: string; quem: 'A' | 'B'; texto: string }>;
  parts: ReturnType<typeof splitPodcastVideoParts>;
  totalChars: number;
  estimatedSeconds: number;
  presenters: { A: PodcastVideoPresenterRef; B: PodcastVideoPresenterRef };
  method: PodcastVideoMethod;
  wide: PodcastVideoWideSource;
  options: PodcastVideoJobOptions;
  rehearsal: boolean;
  /** o aviso de IA foi ligado à força (apresentador real) */
  aiNoticeForced: boolean;
}

const SPEAKER_LABEL = { A: 'Voz 1', B: 'Voz 2' } as const;

function resolvePresenter(slot: 'A' | 'B', choice: { key: string; lookId: string }, options: readonly PodcastVideoPresenterOption[]): PodcastVideoPresenterRef {
  const o = options.find((x) => x.key === choice.key);
  if (!o) throw new DomainError('VALIDATION', `O apresentador escolhido para a ${SPEAKER_LABEL[slot]} não está na biblioteca.`);
  if (!o.usable) throw new DomainError('VALIDATION', `${o.name} (${SPEAKER_LABEL[slot]}) não pode ser usado: ${o.reason ?? 'falta algo no cadastro.'}`);
  const look = o.looks.find((l) => l.lookId === choice.lookId);
  if (!look) throw new DomainError('VALIDATION', `O visual escolhido para ${o.name} não é deste apresentador. Escolha de novo.`);
  return {
    templateKey: o.key,
    name: o.name,
    pronoun: o.pronoun,
    voiceId: o.voice.voiceId,
    ...(o.voice.voiceName ? { voiceName: o.voice.voiceName } : {}),
    lookId: look.lookId,
    lookLabel: look.label,
    real: o.real,
    ...(o.captureId ? { captureId: o.captureId } : {}),
  };
}

/**
 * Plano da produção (puro): exige roteiro do podcast com falas e APROVADO (o áudio do podcast não precisa estar
 * ligado), resolve e valida a dupla contra as opções e devolve falas, impressão, partes e as opções normalizadas.
 * A autorização dos apresentadores reais é conferida à parte, no banco (`assertRealPresentersAuthorized`).
 */
export function podcastVideoPlan(doc: CourseDocument, choice: PodcastVideoChoice, options: readonly PodcastVideoPresenterOption[]): PodcastVideoPlan {
  const p = podcastOf(doc);
  const script = p?.script;
  if (!script?.lines.some((l) => l.texto.trim())) throw new DomainError('VALIDATION', 'Este curso ainda não tem roteiro de podcast. Escreva e aprove o roteiro na tela do podcast do curso.');
  if (!isPodcastScriptApproved(script)) throw new DomainError('VALIDATION', 'O roteiro do podcast ainda não está aprovado. Aprove o roteiro na tela do podcast do curso: nada é produzido sem roteiro aprovado.');
  const A = resolvePresenter('A', choice.presenters.A, options);
  const B = resolvePresenter('B', choice.presenters.B, options);
  if (A.templateKey === B.templateKey) throw new DomainError('VALIDATION', 'Escolha dois apresentadores diferentes.');
  if (A.voiceId === B.voiceId) throw new DomainError('VALIDATION', `${A.name} e ${B.name} usam a mesma voz. Escolha apresentadores com vozes diferentes.`);
  const lines = script.lines.filter((l) => l.texto.trim()).map((l) => ({ id: l.id, quem: l.quem, texto: l.texto.trim() }));
  const parts = splitPodcastVideoParts(lines, { A: A.voiceId, B: B.voiceId }, { modelId: PODCAST_MODEL_ID });
  if (parts.some((x) => x.chars > PODCAST_REQUEST_MAX_CHARS)) throw new DomainError('VALIDATION', `Uma sequência de falas da mesma voz passa de ${PODCAST_REQUEST_MAX_CHARS} caracteres. Divida as falas no roteiro antes de produzir.`);
  const totalChars = podcastChars(lines);
  const forced = podcastVideoRequiresAiNotice([A, B]);
  return {
    scriptHash: podcastScriptHash(script.lines),
    titulo: script.titulo || doc.title,
    pergunta: script.pergunta?.trim() || null,
    lines,
    parts,
    totalChars,
    estimatedSeconds: estimatePodcastSeconds(totalChars),
    presenters: { A, B },
    method: choice.method,
    wide: choice.wide,
    options: { ...choice.options, aiNotice: forced ? true : choice.options.aiNotice },
    rehearsal: choice.rehearsal,
    aiNoticeForced: forced,
  };
}

/** Plano completo: opções da biblioteca + plano puro + autorização dos apresentadores reais. */
export async function buildPodcastVideoPlan(db: Database, workspaceId: string, doc: CourseDocument, choice: PodcastVideoChoice): Promise<PodcastVideoPlan> {
  const options = await podcastVideoPresenterOptions(db, workspaceId);
  const plan = podcastVideoPlan(doc, choice, options);
  await assertRealPresentersAuthorized(db, workspaceId, [plan.presenters.A, plan.presenters.B]);
  return plan;
}

/* ------------------------------------------------------------------ */
/* Orçamento                                                            */
/* ------------------------------------------------------------------ */

export interface PodcastVideoQuoteResult {
  audioUsd: number;
  videoEstimateUsd: number;
  wideEstimateUsd: number;
  totalEstimateUsd: number;
  chargedChars: number;
  totalChars: number;
  parts: number;
  reusedParts: number;
  estimatedSeconds: number;
  takeSeconds: number;
  stats: PodcastVideoCutStats;
}

type PricesLike = ReturnType<typeof podcastVideoPrices>;

/**
 * Orçamento a partir do plano (puro). O áudio é exato (partes não reaproveitadas); o vídeo é ESTIMATIVA feita com
 * tempos sintéticos do roteiro (ainda não há áudio): o valor exato sai depois da etapa 1. Simulado = dólares zerados.
 */
export function podcastVideoQuoteFromPlan(
  plan: Pick<PodcastVideoPlan, 'lines' | 'parts' | 'totalChars' | 'estimatedSeconds' | 'method' | 'wide' | 'options'>,
  reusedKeys: ReadonlySet<string>,
  opts: { simulated: boolean; prices: PricesLike },
): PodcastVideoQuoteResult {
  const chargedChars = plan.parts.filter((p) => !reusedKeys.has(p.key)).reduce((n, p) => n + p.chars, 0);
  const reusedParts = plan.parts.filter((p) => reusedKeys.has(p.key)).length;
  const segments = syntheticPodcastVideoSegments(plan.lines, { leadIn: PODCAST_VIDEO_RULES.leadInSeconds });
  const turns = buildPodcastVideoTurns(segments);
  const lastEnd = segments.reduce((m, s) => Math.max(m, s.end), 0);
  const duration = lastEnd + PODCAST_VIDEO_RULES.tailOutSeconds;
  const cut = planPodcastVideoCuts(turns, duration, { seed: 1, wide: plan.wide !== 'none', wideSyncsLips: plan.wide === 'split', reactions: plan.options.reactions });
  const takes = planPodcastVideoTakes(cut, { method: plan.method, wideNeedsBoth: plan.wide === 'split' });
  const takeSeconds = podcastVideoTakeSeconds(takes);
  const wideBankSeconds = plan.wide === 'bank' ? PODCAST_VIDEO_WIDE_SECONDS : 0;
  const q = quotePodcastVideo({ chargedChars, takeSeconds, wideBankSeconds, prices: opts.prices });
  const z = opts.simulated;
  return {
    audioUsd: z ? 0 : q.audioUsd,
    videoEstimateUsd: z ? 0 : q.videoUsd,
    wideEstimateUsd: z ? 0 : q.wideUsd,
    totalEstimateUsd: z ? 0 : q.totalUsd,
    chargedChars,
    totalChars: plan.totalChars,
    parts: plan.parts.length,
    reusedParts,
    estimatedSeconds: plan.estimatedSeconds,
    takeSeconds,
    stats: cut.stats,
  };
}

/** Orçamento com as partes já gravadas no workspace (mesma chave, mesmo modo) custando zero. */
export async function podcastVideoQuote(db: Database, workspaceId: string, plan: PodcastVideoPlan, opts: { method: PodcastVideoMethod; wide: PodcastVideoWideSource; simulated: boolean }) {
  const reuse = await podcastVideo.reusablePodcastVideoParts(db, { workspaceId, keys: plan.parts.map((p) => p.key), simulated: opts.simulated });
  const q = podcastVideoQuoteFromPlan({ ...plan, method: opts.method, wide: opts.wide }, new Set(reuse.keys()), { simulated: opts.simulated, prices: podcastVideoPrices() });
  return { ...q, reuse };
}

/** Sorteio dos cortes estável para o roteiro: inteiro positivo derivado da impressão (FNV-1a de 32 bits). */
export function podcastVideoSeedFromHash(scriptHash: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < scriptHash.length; i++) h = Math.imul(h ^ scriptHash.charCodeAt(i), 0x01000193) >>> 0;
  return (h % 2147483646) + 1;
}

/** Partes do pedido de criação: as reaproveitadas já entram com o áudio, a resposta bruta e os tempos. */
export function podcastVideoJobParts(plan: Pick<PodcastVideoPlan, 'parts'>, reuse: ReadonlyMap<string, { part: podcastVideo.PodcastVideoPart; jobId: string }>): podcastVideo.PodcastVideoPart[] {
  return plan.parts.map((p) => {
    const r = reuse.get(p.key);
    return {
      index: p.index,
      key: p.key,
      chars: p.chars,
      falaIds: p.falaIds,
      inputs: p.inputs,
      ...(r ? { assetId: r.part.assetId, rawAssetId: r.part.rawAssetId, segments: r.part.segments, reusedFrom: r.jobId } : {}),
    };
  });
}

/** Entrada congelada na produção. */
export function podcastVideoJobInput(plan: PodcastVideoPlan): podcastVideo.PodcastVideoJobInput {
  return {
    scriptHash: plan.scriptHash,
    titulo: plan.titulo,
    pergunta: plan.pergunta,
    lines: plan.lines,
    modelId: PODCAST_MODEL_ID,
    outputFormat: PODCAST_OUTPUT_FORMAT,
    presenters: plan.presenters,
    method: plan.method,
    wide: plan.wide,
    options: plan.options,
    seed: podcastVideoSeedFromHash(plan.scriptHash),
    estimatedSeconds: plan.estimatedSeconds,
    rehearsal: plan.rehearsal,
  };
}

/** Opções da remontagem: o aviso de IA continua forçado com apresentador real. */
export function podcastVideoEditInput(input: Pick<podcastVideo.PodcastVideoJobInput, 'seed' | 'presenters'>, req: { reshuffle?: boolean; options?: Partial<Pick<PodcastVideoJobOptions, 'reactions' | 'titleCard' | 'aiNotice'>> }) {
  const options: Partial<PodcastVideoJobOptions> = Object.fromEntries(Object.entries(req.options ?? {}).filter(([, v]) => typeof v === 'boolean'));
  if (podcastVideoRequiresAiNotice([input.presenters.A, input.presenters.B])) options.aiNotice = true;
  return { seed: req.reshuffle ? input.seed + 1 : input.seed, options };
}

/** Produção do curso (404 quando não existe ou é de outro curso). */
export async function requirePodcastVideoJob(db: Database, courseId: string, jobId: string) {
  const job = await podcastVideo.getPodcastVideoJob(db, jobId);
  if (!job || job.courseId !== courseId) throw new DomainError('NOT_FOUND', 'Produção não encontrada');
  return job;
}
