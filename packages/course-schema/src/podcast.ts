import { z } from 'zod';
import type { CourseDocument } from './course';

/**
 * Podcast do curso: UM episódio de duas vozes em torno de UMA pergunta do público, respondida com o que o curso
 * ensina, gravado no ElevenLabs (Text to Dialogue). É um extra OPCIONAL por curso (desligado por padrão). Fica no
 * documento do curso (`extras.podcast`), para ser congelado em cada versão publicada junto com o resto:
 * - `options`: ligado ou não, duração, a segunda voz, a pergunta do autor (opcional) e os dois campos livres;
 * - `script`: o roteiro (a pergunta do episódio e as falas), com os avisos da conferência e a aprovação humana;
 * - `audio`: o MP3 gravado, com a impressão do roteiro de onde saiu.
 *
 * A aprovação e o áudio guardam a impressão (`podcastScriptHash`) das falas. Editar uma fala muda a impressão:
 * o roteiro volta a "a aprovar" e o áudio fica "desatualizado", sem precisar de uma troca de estado explícita.
 * O aluno só recebe o áudio quando a impressão do áudio bate com a do roteiro aprovado (`publishedPodcastOf`).
 */

export const PODCAST_SPEAKERS = ['A', 'B'] as const;
export type PodcastSpeaker = (typeof PODCAST_SPEAKERS)[number];

/** Tipos de fala (os mesmos do piloto de escuta). */
export const PODCAST_LINE_TYPES = ['gancho', 'ensinamento', 'exemplo_novo', 'conversa', 'recapitulacao', 'fecho'] as const;
export type PodcastLineType = (typeof PODCAST_LINE_TYPES)[number];
export const PODCAST_LINE_TYPE_LABELS: Record<PodcastLineType, string> = {
  gancho: 'Gancho',
  ensinamento: 'Ensinamento',
  exemplo_novo: 'Exemplo novo',
  conversa: 'Conversa',
  recapitulacao: 'Recapitulação',
  fecho: 'Fecho',
};

/** Duração do episódio: orçamento de caracteres do roteiro (o piloto mediu cerca de 15 caracteres por segundo). */
export const PODCAST_LENGTHS = {
  curto: { label: 'Curto', minutes: 'cerca de 2 a 3 min', minChars: 1500, targetChars: 1800, maxChars: 1900 },
  completo: { label: 'Completo', minutes: 'cerca de 5 a 7 min', minChars: 4200, targetChars: 4800, maxChars: 4900 },
} as const;
export type PodcastLength = keyof typeof PODCAST_LENGTHS;
export const PODCAST_LENGTH_KEYS = Object.keys(PODCAST_LENGTHS) as PodcastLength[];

/** Nenhuma fala passa disso (o modelo de voz perde o ritmo em falas longas). */
export const PODCAST_LINE_MAX_CHARS = 230;
/** Limite de texto de uma fala gravada (com folga para a revisão humana; a regra de 230 vira aviso). */
export const PODCAST_LINE_HARD_MAX_CHARS = 600;
export const PODCAST_MAX_LINES = 240;
/** Caracteres falados por segundo (piloto: 4.782 caracteres em 321 s; 1.879 em 125 s). */
export const PODCAST_CHARS_PER_SECOND = 15;
/** Campos livres do autor. */
export const PODCAST_FREE_TEXT_MAX = 600;
/** Pergunta do episódio pedida pelo autor (uma dúvida do público, do jeito que ele diria). */
export const PODCAST_QUESTION_MAX = 140;
/** Pergunta do episódio guardada no roteiro (a do autor ou a que a IA escolheu; com folga para a revisão). */
export const PODCAST_SCRIPT_QUESTION_MAX = 200;
/** Aulas distintas acima disso viram aviso: o episódio responde a uma pergunta, não resume o curso. */
export const PODCAST_MAX_LESSONS = 5;
/** Falas curtas (menos de 80 caracteres) alternando as vozes: mais de 6 seguidas é pingue-pongue. */
export const PODCAST_SHORT_LINE_CHARS = 80;
export const PODCAST_PING_PONG_MAX = 6;

export const PodcastLineSchema = z.object({
  /** identificador estável da fala (os avisos e o áudio apontam para ele) */
  id: z.string().min(1).max(24),
  quem: z.enum(PODCAST_SPEAKERS),
  tipo: z.enum(PODCAST_LINE_TYPES),
  /** aula de onde vem o ensinamento (ou que o exemplo ilustra); null quando a fala não ensina nada específico */
  aulaId: z.string().max(64).nullable(),
  texto: z.string().max(PODCAST_LINE_HARD_MAX_CHARS),
});
export type PodcastLine = z.infer<typeof PodcastLineSchema>;

export const PodcastBlockSchema = z.object({
  tema: z.string().max(200),
  aulaIds: z.array(z.string().max(64)).max(200),
});
export type PodcastBlock = z.infer<typeof PodcastBlockSchema>;

/** Aviso para a revisão humana: problema da conferência da IA ou regra conferida no código. */
export const PodcastWarningSchema = z.object({
  /** fala a que o aviso se refere; ausente = o roteiro inteiro */
  falaId: z.string().max(24).optional(),
  tipo: z.string().max(40),
  trecho: z.string().max(400).optional(),
  explicacao: z.string().max(600),
  origem: z.enum(['conferencia', 'regra']),
});
export type PodcastWarning = z.infer<typeof PodcastWarningSchema>;

export const PodcastApprovalSchema = z.object({
  /** impressão das falas aprovadas (`podcastScriptHash`) */
  hash: z.string().max(40),
  at: z.string().max(40),
  by: z.string().max(64),
  byName: z.string().max(120).optional(),
});
export type PodcastApproval = z.infer<typeof PodcastApprovalSchema>;

export const PodcastScriptSchema = z.object({
  titulo: z.string().max(200).default(''),
  /** pergunta do público em torno da qual o episódio gira (a do autor ou a que a IA escolheu); roteiros antigos não têm */
  pergunta: z.string().max(PODCAST_SCRIPT_QUESTION_MAX).optional(),
  /** duração pedida quando o roteiro foi gerado */
  length: z.enum(['curto', 'completo']).optional(),
  blocos: z.array(PodcastBlockSchema).max(60).default([]),
  lines: z.array(PodcastLineSchema).max(PODCAST_MAX_LINES).default([]),
  /** avisos da conferência que sobraram depois dos reparos (para a revisão humana) */
  warnings: z.array(PodcastWarningSchema).max(200).default([]),
  generatedAt: z.string().max(40).optional(),
  /** aprovação humana; vale só enquanto a impressão bater com as falas atuais */
  approval: PodcastApprovalSchema.optional(),
});
export type PodcastScript = z.infer<typeof PodcastScriptSchema>;

export const PodcastOptionsSchema = z.object({
  enabled: z.boolean().default(false),
  length: z.enum(['curto', 'completo']).default('curto'),
  /** segunda voz (ElevenLabs): ausente = a sugerida pela biblioteca */
  secondVoice: z.object({ voiceId: z.string().min(1).max(120), voiceName: z.string().max(120).optional() }).optional(),
  /** pergunta do episódio pedida pelo autor; ausente = a IA escolhe */
  question: z.string().max(PODCAST_QUESTION_MAX).optional(),
  /** contextos que o autor quer nos exemplos novos */
  exampleContexts: z.string().max(PODCAST_FREE_TEXT_MAX).optional(),
  /** o que evitar */
  avoid: z.string().max(PODCAST_FREE_TEXT_MAX).optional(),
});
export type PodcastOptions = z.infer<typeof PodcastOptionsSchema>;

/** Uma parte gravada (um pedido ao Text to Dialogue): as falas dela, para o podcast visual futuro. */
export const PodcastAudioPartSchema = z.object({
  falaIds: z.array(z.string().max(24)).max(PODCAST_MAX_LINES),
  chars: z.number().int().min(0),
});

export const PodcastAudioSchema = z.object({
  assetId: z.string().max(64),
  /** impressão das falas de onde o áudio saiu */
  scriptHash: z.string().max(40),
  durationSeconds: z.number().min(0),
  simulated: z.boolean().default(false),
  jobId: z.string().max(64),
  recordedAt: z.string().max(40),
  voices: z.object({ A: z.string().max(120), B: z.string().max(120) }),
  model: z.string().max(60),
  /** na ordem: quais falas foram em cada parte */
  parts: z.array(PodcastAudioPartSchema).max(100).default([]),
});
export type PodcastAudio = z.infer<typeof PodcastAudioSchema>;

export const CoursePodcastSchema = z.object({
  options: PodcastOptionsSchema.prefault({}),
  script: PodcastScriptSchema.optional(),
  audio: PodcastAudioSchema.optional(),
});
export type CoursePodcast = z.infer<typeof CoursePodcastSchema>;

/* ------------------------------------------------------------------ */
/* Impressão, aprovação e estado do áudio                              */
/* ------------------------------------------------------------------ */

/** Hash de 64 bits (duas FNV-1a de 32 bits), em hexadecimal: roda no navegador e no servidor, sem dependência. */
function hash64(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x01000193 + 0x2c) >>> 0;
    h2 = (h2 ^ (h2 >>> 15)) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** Impressão das falas: quem fala e o texto, na ordem (tipo, aula, pergunta e blocos não mudam o áudio). */
export function podcastScriptHash(lines: readonly Pick<PodcastLine, 'quem' | 'texto'>[]): string {
  return hash64(JSON.stringify(lines.map((l) => [l.quem, l.texto.trim()])));
}

export function isPodcastScriptApproved(script: Pick<PodcastScript, 'lines' | 'approval'> | undefined | null): boolean {
  return !!script?.approval && script.lines.length > 0 && script.approval.hash === podcastScriptHash(script.lines);
}

/** Estado do roteiro para o estúdio. */
export type PodcastScriptState = 'none' | 'pending' | 'approved';
export function podcastScriptState(podcast: Pick<CoursePodcast, 'script'> | undefined): PodcastScriptState {
  if (!podcast?.script?.lines.length) return 'none';
  return isPodcastScriptApproved(podcast.script) ? 'approved' : 'pending';
}

/**
 * Estado do áudio: `none` (não gravado), `current` (bate com o roteiro aprovado), `stale` (o roteiro mudou depois
 * da gravação, ou ainda não foi aprovado de novo). Áudio desatualizado nunca chega ao aluno.
 */
export type PodcastAudioState = 'none' | 'current' | 'stale';
export function podcastAudioState(podcast: Pick<CoursePodcast, 'script' | 'audio'> | undefined): PodcastAudioState {
  if (!podcast?.audio) return 'none';
  const script = podcast.script;
  if (!script || !isPodcastScriptApproved(script)) return 'stale';
  return podcast.audio.scriptHash === podcastScriptHash(script.lines) ? 'current' : 'stale';
}

export function podcastOf(doc: { extras?: { podcast?: CoursePodcast } }): CoursePodcast | undefined {
  return doc.extras?.podcast;
}

/**
 * O que o aluno recebe de uma versão publicada: as falas e o áudio, só quando o podcast está ligado, o roteiro está
 * aprovado e o áudio bate com ele. Qualquer outro caso: null (o bloco não aparece).
 */
export function publishedPodcastOf(doc: { extras?: { podcast?: CoursePodcast } }): { lines: PodcastLine[]; audio: PodcastAudio; titulo: string; pergunta: string | null } | null {
  const p = podcastOf(doc);
  if (!p?.options.enabled || !p.script || !p.audio) return null;
  if (podcastAudioState(p) !== 'current') return null;
  return { lines: p.script.lines, audio: p.audio, titulo: p.script.titulo, pergunta: p.script.pergunta?.trim() || null };
}

/** Grava o roteiro aprovado (impressão das falas atuais, quem aprovou e quando). */
export function withPodcastApproval<T extends { extras?: { podcast?: CoursePodcast } }>(doc: T, by: { userId: string; name?: string }, at = new Date().toISOString()): T {
  const p = podcastOf(doc);
  if (!p?.script?.lines.length) return doc;
  const approval: PodcastApproval = { hash: podcastScriptHash(p.script.lines), at, by: by.userId, ...(by.name ? { byName: by.name.slice(0, 120) } : {}) };
  return { ...doc, extras: { ...(doc.extras ?? {}), podcast: { ...p, script: { ...p.script, approval } } } };
}

/**
 * Leva um roteiro novo (vindo da IA) para a revisão: substitui o roteiro, sem aprovação. As opções e o áudio
 * gravado ficam; o áudio antigo passa a valer como desatualizado até regravar.
 */
export function withPodcastScript<T extends { extras?: { podcast?: CoursePodcast } }>(doc: T, script: Omit<PodcastScript, 'approval'>): T {
  const p = podcastOf(doc) ?? CoursePodcastSchema.parse({});
  const { approval: _drop, ...clean } = script as PodcastScript;
  return { ...doc, extras: { ...(doc.extras ?? {}), podcast: { ...p, script: clean } } };
}

/**
 * Autosave do estúdio: a aprovação e o áudio são gravados só pelo servidor (rota de aprovação e worker). Ao gravar o
 * rascunho vindo do navegador, esses dois campos ficam como estão no servidor.
 */
export function keepServerPodcastFields<T extends { extras?: { podcast?: CoursePodcast } }>(incoming: T, current: { extras?: { podcast?: CoursePodcast } }): T {
  const cur = podcastOf(current);
  const inc = podcastOf(incoming);
  if (!inc && !cur?.audio && !cur?.script?.approval) return incoming;
  if (!inc) return incoming;
  const next: CoursePodcast = { ...inc };
  if (cur?.audio) next.audio = cur.audio;
  else delete next.audio;
  if (next.script) {
    const script = { ...next.script };
    if (cur?.script?.approval) script.approval = cur.script.approval;
    else delete script.approval;
    next.script = script;
  }
  return { ...incoming, extras: { ...(incoming.extras ?? {}), podcast: next } };
}

/* ------------------------------------------------------------------ */
/* Medidas                                                             */
/* ------------------------------------------------------------------ */

export function podcastChars(lines: readonly Pick<PodcastLine, 'texto'>[]): number {
  return lines.reduce((n, l) => n + l.texto.trim().length, 0);
}

/** Duração estimada em segundos a partir dos caracteres do roteiro. */
export function estimatePodcastSeconds(chars: number): number {
  return Math.max(1, Math.round(chars / PODCAST_CHARS_PER_SECOND));
}

/** "2 min 10 s" */
export function formatPodcastDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (!m) return `${r} s`;
  return r ? `${m} min ${r} s` : `${m} min`;
}

/* ------------------------------------------------------------------ */
/* Validação determinística (o que o código confere sem IA)            */
/* ------------------------------------------------------------------ */

export const PODCAST_RULE_TYPES = [
  'tamanho',
  'fala_longa',
  'fala_vazia',
  'aula_inexistente',
  'ensinamento_sem_aula',
  'bloco_sem_exemplo',
  'palavra_proibida',
  'muitas_aulas',
  'pingue_pongue',
  'recapitulacao',
  'sem_pergunta',
] as const;
export type PodcastRuleType = (typeof PODCAST_RULE_TYPES)[number];

export interface PodcastRuleIssue {
  tipo: PodcastRuleType;
  falaId?: string;
  trecho?: string;
  explicacao: string;
}

function fold(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const FORBIDDEN = /\b(podcasts?|episodios?|ouvintes?)\b/;

/**
 * Blocos do roteiro: os momentos da conversa que a IA marcou (a dúvida, a virada, o caso, e amanhã). Sem blocos, não
 * há o que conferir: o episódio não segue os módulos do curso, então não se exige um exemplo por módulo.
 */
function blocksOf(script: Pick<PodcastScript, 'blocos'>): PodcastBlock[] {
  return script.blocos.filter((b) => b.aulaIds.length);
}

/** Sequências de mais de 6 falas curtas alternando A e B (pingue-pongue): a primeira fala e o tamanho de cada uma. */
function pingPongRuns(lines: readonly PodcastLine[]): Array<{ start: PodcastLine; count: number }> {
  const runs: Array<{ start: PodcastLine; count: number }> = [];
  let start: PodcastLine | null = null;
  let count = 0;
  let prev: PodcastLine | null = null;
  const close = () => {
    if (start && count > PODCAST_PING_PONG_MAX) runs.push({ start, count });
  };
  for (const l of lines) {
    const t = l.texto.trim();
    const short = !!t && t.length < PODCAST_SHORT_LINE_CHARS;
    if (short && prev && start && prev.quem !== l.quem) count++;
    else {
      close();
      start = short ? l : null;
      count = short ? 1 : 0;
    }
    prev = short ? l : null;
  }
  close();
  return runs;
}

/**
 * Regras conferidas no código: tamanho total dentro da faixa da duração, nenhuma fala acima de 230 caracteres ou
 * vazia, `aulaId` que existe no curso, ensinamento com aula, pelo menos um exemplo novo por bloco (bloco = momento da
 * conversa), ninguém diz "podcast", "episódio" nem "ouvinte". Avisos de forma do episódio em torno de uma pergunta:
 * mais de 5 aulas citadas, pingue-pongue de falas curtas, recapitulação e roteiro sem a pergunta.
 * Nenhuma regra exige todas as aulas nem a ordem do curso. Nenhuma bloqueia a aprovação: tudo vira aviso na revisão.
 */
export function validatePodcastScript(
  script: Pick<PodcastScript, 'blocos' | 'lines'> & { pergunta?: string | null },
  ctx: { lessonIds: Iterable<string>; length: PodcastLength },
): PodcastRuleIssue[] {
  const issues: PodcastRuleIssue[] = [];
  const lessonIds = new Set(ctx.lessonIds);
  const range = PODCAST_LENGTHS[ctx.length];
  const total = podcastChars(script.lines);
  if (!script.lines.length) issues.push({ tipo: 'tamanho', explicacao: 'O roteiro não tem falas.' });
  else if (total > range.maxChars) issues.push({ tipo: 'tamanho', explicacao: `O roteiro tem ${total} caracteres; o limite da duração "${PODCAST_LENGTHS[ctx.length].label.toLowerCase()}" é ${range.maxChars} (alvo de ${range.minChars} a ${range.maxChars}).` });
  else if (total < range.minChars) issues.push({ tipo: 'tamanho', explicacao: `O roteiro tem ${total} caracteres; para a duração "${PODCAST_LENGTHS[ctx.length].label.toLowerCase()}" o mínimo é ${range.minChars}.` });
  for (const l of script.lines) {
    const t = l.texto.trim();
    if (!t) {
      issues.push({ tipo: 'fala_vazia', falaId: l.id, explicacao: 'Fala sem texto.' });
      continue;
    }
    if (t.length > PODCAST_LINE_MAX_CHARS) issues.push({ tipo: 'fala_longa', falaId: l.id, trecho: t.slice(0, 80), explicacao: `A fala tem ${t.length} caracteres; o máximo é ${PODCAST_LINE_MAX_CHARS}. Divida em duas ou corte.` });
    if (l.aulaId && !lessonIds.has(l.aulaId)) issues.push({ tipo: 'aula_inexistente', falaId: l.id, trecho: l.aulaId, explicacao: `A aula "${l.aulaId}" não existe no curso.` });
    if (l.tipo === 'ensinamento' && !l.aulaId) issues.push({ tipo: 'ensinamento_sem_aula', falaId: l.id, trecho: t.slice(0, 80), explicacao: 'Fala de ensinamento sem a aula de onde veio.' });
    if (l.tipo === 'exemplo_novo' && !l.aulaId) issues.push({ tipo: 'ensinamento_sem_aula', falaId: l.id, trecho: t.slice(0, 80), explicacao: 'Exemplo novo sem a aula do ensinamento que ilustra.' });
    const m = FORBIDDEN.exec(fold(t));
    if (m) issues.push({ tipo: 'palavra_proibida', falaId: l.id, trecho: m[0], explicacao: `Ninguém diz "podcast", "episódio" nem "ouvinte"; a fala usa "${m[0]}".` });
  }
  for (const b of blocksOf(script)) {
    const ids = new Set(b.aulaIds);
    if (!script.lines.some((l) => l.tipo === 'exemplo_novo' && l.aulaId && ids.has(l.aulaId))) issues.push({ tipo: 'bloco_sem_exemplo', trecho: b.tema, explicacao: `O bloco "${b.tema}" não tem nenhum exemplo novo.` });
  }
  // forma do episódio: uma pergunta, poucas aulas, ritmo variado, sem recapitulação
  const cited = new Set(script.lines.map((l) => l.aulaId).filter((id): id is string => !!id));
  if (cited.size > PODCAST_MAX_LESSONS) issues.push({ tipo: 'muitas_aulas', explicacao: `O roteiro cita ${cited.size} aulas. O episódio responde a uma pergunta: fique com as que ajudam a responder (no máximo quatro) e deixe o resto de fora.` });
  for (const r of pingPongRuns(script.lines)) issues.push({ tipo: 'pingue_pongue', falaId: r.start.id, trecho: r.start.texto.trim().slice(0, 80), explicacao: `A partir desta fala, ${r.count} falas curtas seguidas alternando as vozes. Junte algumas numa história ou num raciocínio contado em três ou quatro falas seguidas da mesma pessoa.` });
  for (const l of script.lines) if (l.tipo === 'recapitulacao') issues.push({ tipo: 'recapitulacao', falaId: l.id, trecho: l.texto.trim().slice(0, 80), explicacao: 'O episódio não recapitula. Termine numa pergunta devolvida a quem ouve ou numa ação pequena para fazer hoje.' });
  if (!script.pergunta?.trim()) issues.push({ tipo: 'sem_pergunta', explicacao: 'O roteiro não diz qual é a pergunta do episódio. Escreva a dúvida do público que a conversa responde.' });
  return issues;
}

/** Avisos de regra no formato guardado no roteiro. */
export function ruleIssuesAsWarnings(issues: readonly PodcastRuleIssue[]): PodcastWarning[] {
  return issues.map((i) => ({ ...(i.falaId ? { falaId: i.falaId } : {}), tipo: i.tipo, ...(i.trecho ? { trecho: i.trecho.slice(0, 400) } : {}), explicacao: i.explicacao.slice(0, 600), origem: 'regra' as const }));
}

/** Gera um id de fala que ainda não existe no roteiro. */
export function newPodcastLineId(lines: readonly Pick<PodcastLine, 'id'>[]): string {
  const taken = new Set(lines.map((l) => l.id));
  let n = lines.length + 1;
  while (taken.has(`f${n}`)) n++;
  return `f${n}`;
}

/** Ids de aula do curso (para validar `aulaId`). */
export function courseLessonIds(doc: Pick<CourseDocument, 'modules'>): string[] {
  return doc.modules.flatMap((m) => m.lessons.map((l) => l.id));
}

/** Rótulo neutro de quem fala, para a transcrição do aluno. */
export const PODCAST_SPEAKER_LABELS: Record<PodcastSpeaker, string> = { A: 'Voz 1', B: 'Voz 2' };
