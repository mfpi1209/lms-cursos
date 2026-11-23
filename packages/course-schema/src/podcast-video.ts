/**
 * Podcast em VÍDEO do curso: o mesmo roteiro de duas vozes do podcast em áudio, montado como programa de mesa de
 * três câmeras (estudo em `podcast-cursos/` e desenho em `docs/planos/podcast-em-video.md`):
 * - o áudio é gravado antes e manda em tudo (ElevenLabs, diálogo com o tempo de cada fala);
 * - cada apresentador tem uma câmera em close (avatar do HeyGen falando só a própria voz; calado enquanto ouve);
 * - o plano aberto mostra os dois (tela dividida a partir dos closes, ou um clipe mudo da dupla);
 * - um plano de cortes calculado dos tempos do áudio decide o que vai ao ar: close de quem fala na maior parte do
 *   tempo, espiada de 1 a 3 s em quem ouve, aberto na abertura, no riso, na virada e no fecho.
 *
 * Este arquivo é PURO (roda no navegador e no servidor, sem rede, sem ffmpeg, sem relógio): tipos, o plano de
 * cortes, o plano de tomadas e o orçamento. Tempos sempre em segundos, na linha do tempo do episódio (0 = começo do
 * áudio-mestre, já com o silêncio de entrada).
 */

export const PODCAST_VIDEO_PLAN_VERSION = 'podcast-video-cuts-1';
export const PODCAST_VIDEO_FPS = 25;

export type PodcastVideoSpeaker = 'A' | 'B';
/** A e B: close de cada apresentador; W: plano aberto com os dois. */
export type PodcastVideoCamera = 'A' | 'B' | 'W';

/**
 * Método de vídeo:
 * - `tracks`: uma faixa por apresentador cobrindo o episódio inteiro (2 x a duração no HeyGen; reedição livre);
 * - `clips`: só as janelas em que cada um aparece no plano de cortes (mais barato; reeditar pede tomadas novas).
 */
export const PODCAST_VIDEO_METHODS = ['tracks', 'clips'] as const;
export type PodcastVideoMethod = (typeof PODCAST_VIDEO_METHODS)[number];
export const PODCAST_VIDEO_METHOD_LABELS: Record<PodcastVideoMethod, string> = {
  tracks: 'Duas faixas inteiras',
  clips: 'Só o que vai ao ar',
};

/**
 * Plano aberto:
 * - `split`: os dois closes lado a lado (sem custo; a boca acompanha a fala);
 * - `bank`: clipe mudo da dupla gerado uma vez e reaproveitado (pago; sem sincronia labial, então evita fala longa);
 * - `none`: sem plano aberto.
 */
export const PODCAST_VIDEO_WIDE_SOURCES = ['split', 'bank', 'none'] as const;
export type PodcastVideoWideSource = (typeof PODCAST_VIDEO_WIDE_SOURCES)[number];
export const PODCAST_VIDEO_WIDE_LABELS: Record<PodcastVideoWideSource, string> = {
  split: 'Os dois lado a lado',
  bank: 'Clipe da dupla na mesa',
  none: 'Sem plano aberto',
};

/** Regras de corte (kit de prompts, M2; números medidos no estudo do Flow). */
export const PODCAST_VIDEO_RULES = {
  /** silêncio antes da primeira fala e depois da última, no áudio-mestre (s) */
  leadInSeconds: 1.2,
  tailOutSeconds: 1.0,
  /** o corte chega depois de a outra pessoa começar a falar (s) */
  cutDelayMin: 0.3,
  cutDelayMax: 1.0,
  /** fala mais curta que isto não ganha câmera: fica como voz fora de quadro ("hum", "sério?") */
  offscreenTurnMaxSeconds: 1.2,
  /** reação de quem ouve */
  reactionMinSeconds: 1.2,
  reactionMaxSeconds: 2.6,
  /** uma reação a cada tanto de fala contínua no mesmo close (s) */
  reactionEverySeconds: 20,
  /** um close só recebe reação se durar mais que isto (s) */
  reactionMinShotSeconds: 12,
  /** a reação nunca cai no começo nem no fim do close (s) */
  reactionHeadGuard: 4,
  reactionTailGuard: 3,
  /** plano aberto */
  wideMinSeconds: 2.5,
  wideMaxSeconds: 5,
  wideTargetShare: 0.14,
  wideMaxShare: 0.2,
  wideMinGapSeconds: 10,
  /** abertura e fecho em plano aberto (s) */
  openingWideSeconds: 2.6,
  closingWideSeconds: 2.4,
  /** nenhum plano dura menos que isto (s) */
  minShotSeconds: 1.0,
  /** metas do tempo de tela */
  speakerCloseMinShare: 0.7,
  speakerCloseMaxShare: 0.85,
} as const;

/** Um trecho de voz do áudio-mestre (vem dos `voice_segments` do ElevenLabs, já na linha do tempo do episódio). */
export interface PodcastVideoSegment {
  speaker: PodcastVideoSpeaker;
  start: number;
  end: number;
  /** falas do roteiro que o trecho cobre */
  falaIds: string[];
  /** texto falado no trecho (com as marcas entre colchetes, como foi enviado) */
  text: string;
}

/** Uma vez de fala: trechos seguidos da mesma pessoa, juntos. */
export interface PodcastVideoTurn {
  index: number;
  speaker: PodcastVideoSpeaker;
  start: number;
  end: number;
  falaIds: string[];
  text: string;
  /** instantes estimados de riso (marcas `[laughs]`, `[laughing]`, `[chuckles]`, `[risos]`), em segundos do episódio */
  laughs: number[];
  /** instantes estimados de fim de frase dentro da vez (bons pontos para uma reação) */
  sentenceEnds: number[];
}

export const PODCAST_VIDEO_SHOT_REASONS = ['abertura', 'fala', 'reacao', 'riso', 'virada', 'fecho'] as const;
export type PodcastVideoShotReason = (typeof PODCAST_VIDEO_SHOT_REASONS)[number];
export const PODCAST_VIDEO_SHOT_REASON_LABELS: Record<PodcastVideoShotReason, string> = {
  abertura: 'Abertura',
  fala: 'Quem fala',
  reacao: 'Reação de quem ouve',
  riso: 'Riso',
  virada: 'Virada de assunto',
  fecho: 'Fecho',
};

/** Um plano do episódio: qual câmera, de quando a quando, e por quê. Planos seguidos nunca repetem a câmera. */
export interface PodcastVideoShot {
  index: number;
  camera: PodcastVideoCamera;
  start: number;
  end: number;
  reason: PodcastVideoShotReason;
  /** vez de fala que motivou o plano (quando houver) */
  turnIndex?: number;
}

export interface PodcastVideoCutStats {
  duration: number;
  shots: number;
  reactions: number;
  wides: number;
  /** fração do tempo em close de quem está falando */
  speakerCloseShare: number;
  /** fração do tempo em close de quem está ouvindo */
  reactionShare: number;
  /** fração do tempo no plano aberto */
  wideShare: number;
  medianShotSeconds: number;
  longestShotSeconds: number;
}

export interface PodcastVideoCutPlan {
  version: string;
  seed: number;
  /** duração do episódio (= duração do áudio-mestre) */
  duration: number;
  shots: PodcastVideoShot[];
  stats: PodcastVideoCutStats;
  /** avisos em português para a revisão (ex.: "sem plano aberto: tempo no close ficou em 100%") */
  notes: string[];
}

export interface PodcastVideoCutOptions {
  /** muda os sorteios (atraso do corte, duração das reações); o mesmo seed dá sempre o mesmo plano */
  seed: number;
  /** há fonte de plano aberto? (`split` ou `bank`) */
  wide: boolean;
  /** o plano aberto acompanha a boca de quem fala? (`split` sim; `bank` não: aí o aberto evita ficar sobre fala longa) */
  wideSyncsLips: boolean;
  reactions: boolean;
  /**
   * Cobertura de imagem de cada apresentador (janelas com vídeo já gerado), para REEDITAR sem gerar nada novo.
   * Ausente = cobertura total. Com cobertura parcial, um plano só usa a câmera de quem tem imagem na janela inteira;
   * senão cai para a câmera que tem (e, sem nenhuma, para o aberto se houver).
   */
  coverage?: Record<PodcastVideoSpeaker, Array<[number, number]>>;
  /**
   * Com `coverage`: o plano aberto pede imagem dos DOIS apresentadores na janela? (`split` sim; `bank` não, o clipe
   * da dupla é outro arquivo). Padrão `true` quando `coverage` é dado; sem `coverage` não tem efeito.
   */
  wideNeedsBoth?: boolean;
}

/** Uma tomada de vídeo a gerar: o apresentador, a janela do episódio que ela cobre. */
export interface PodcastVideoTakePlan {
  /** identificador estável dentro do plano: `A-000`, `B-001`… */
  id: string;
  presenter: PodcastVideoSpeaker;
  from: number;
  to: number;
}

export interface PodcastVideoTakeOptions {
  method: PodcastVideoMethod;
  /** o plano aberto é `split`? (aí as janelas de aberto pedem imagem dos DOIS apresentadores) */
  wideNeedsBoth: boolean;
  /** tamanho máximo de uma tomada (s); faixas mais longas são partidas num momento em que a pessoa está fora do ar */
  maxTakeSeconds?: number;
  /** folga antes e depois de cada janela no método `clips` (s) */
  padSeconds?: number;
  /** janelas da mesma pessoa mais próximas que isto viram uma tomada só, no método `clips` (s) */
  mergeGapSeconds?: number;
  /** tomada mínima (s): o HeyGen não gera bem clipes muito curtos */
  minTakeSeconds?: number;
}

export const PODCAST_VIDEO_TAKE_DEFAULTS = { maxTakeSeconds: 150, padSeconds: 0.6, mergeGapSeconds: 2.5, minTakeSeconds: 3 } as const;

/** Preços usados no orçamento (vêm da tabela de preços de mídia do servidor). */
export interface PodcastVideoPrices {
  elevenLabsUsdPer1kChars: number;
  heygenUsdPerSecond: number;
  heygenCinematicUsdPerSecond: number;
}

export interface PodcastVideoQuoteInput {
  /** caracteres do roteiro ainda não gravados (partes reaproveitadas não entram) */
  chargedChars: number;
  /** segundos de tomadas de avatar a gerar (soma das tomadas que ainda não têm vídeo) */
  takeSeconds: number;
  /** segundos de clipe da dupla a gerar (0 quando o aberto é `split`/`none` ou o clipe já existe) */
  wideBankSeconds: number;
  prices: PodcastVideoPrices;
}

export interface PodcastVideoQuote {
  audioUsd: number;
  videoUsd: number;
  wideUsd: number;
  totalUsd: number;
}

/* ------------------------------------------------------------------ */
/* Funções (implementação abaixo)                                      */
/* ------------------------------------------------------------------ */

/** Quadro mais próximo (25 qps), para que os cortes caiam em quadros inteiros. */
export function snapToFrame(seconds: number, fps: number = PODCAST_VIDEO_FPS): number {
  return Math.round(Math.max(0, seconds) * fps) / fps;
}

/** Gerador determinístico (mulberry32): o mesmo seed dá sempre a mesma sequência em [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* Auxiliares internos                                                 */
/* ------------------------------------------------------------------ */

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const r4 = (n: number) => Math.round(n * 10000) / 10000;
const r6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const otherOf = (s: PodcastVideoSpeaker): PodcastVideoSpeaker => (s === 'A' ? 'B' : 'A');
/** folga na conferência de cobertura: um quadro (os cortes são arredondados para quadros) */
const COVER_EPS = 1 / PODCAST_VIDEO_FPS + 0.001;

const LAUGH_TAGS = new Set(['laughs', 'laughing', 'chuckles', 'giggles', 'risos', 'rindo']);
const SENTENCE_END = new Set(['.', '!', '?', '…']);

/** Texto falado: sem as marcas entre colchetes, espaços normalizados. */
function spokenText(text: string): string {
  return text.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Posições (em caracteres FALADOS) dos risos e dos fins de frase de um texto, e o total de caracteres falados.
 * Marcas entre colchetes não contam; espaços seguidos contam como um.
 */
function textEvents(text: string): { spoken: number; laughs: number[]; ends: number[] } {
  const laughs: number[] = [];
  const ends: number[] = [];
  let spoken = 0;
  let lastSpace = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '[') {
      const close = text.indexOf(']', i + 1);
      if (close > i) {
        if (LAUGH_TAGS.has(text.slice(i + 1, close).trim().toLowerCase())) laughs.push(spoken);
        i = close;
        continue;
      }
    }
    if (/\s/.test(c)) {
      if (!lastSpace) spoken++;
      lastSpace = true;
      continue;
    }
    spoken++;
    lastSpace = false;
    if (SENTENCE_END.has(c)) {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) ends.push(spoken);
    }
  }
  if (lastSpace && spoken > 0) spoken--; // espaço final não é fala
  return { spoken, laughs, ends: ends.map((e) => Math.min(e, spoken)) };
}

/** Sobreposição de [a, b] com [c, d]. */
function overlap(a: number, b: number, c: number, d: number): number {
  return Math.max(0, Math.min(b, d) - Math.max(a, c));
}

/** Janelas ordenadas e fundidas (encostadas ou sobrepostas, até `gap` de distância). */
function mergeWindows(wins: ReadonlyArray<readonly [number, number]>, gap = 0.001): Array<[number, number]> {
  const sorted = wins.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a).map(([a, b]) => [a, b] as [number, number]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const out: Array<[number, number]> = [];
  for (const w of sorted) {
    const last = out[out.length - 1];
    if (last && w[0] - last[1] < gap) last[1] = Math.max(last[1], w[1]);
    else out.push([w[0], w[1]]);
  }
  return out;
}

/** Um plano em construção (sem índice). */
interface Piece {
  camera: PodcastVideoCamera;
  start: number;
  end: number;
  reason: PodcastVideoShotReason;
  turnIndex?: number;
}

/** Pinta `p` por cima da linha do tempo (o que estava embaixo é recortado). */
function paint(line: readonly Piece[], p: Piece): Piece[] {
  if (!(p.end > p.start)) return line.slice();
  const out: Piece[] = [];
  for (const q of line) {
    if (q.end <= p.start || q.start >= p.end) {
      out.push(q);
      continue;
    }
    if (q.start < p.start) out.push({ ...q, end: p.start });
    if (q.end > p.end) out.push({ ...q, start: p.end });
  }
  out.push({ ...p });
  return out.sort((a, b) => a.start - b.start);
}

function mergeSameCamera(line: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const p of line) {
    const last = out[out.length - 1];
    if (last && last.camera === p.camera) last.end = p.end;
    else out.push({ ...p });
  }
  return out;
}

/**
 * Normalização: tempos em quadros (o último plano termina exatamente em `duration`), cobertura contínua de
 * [0, duração], planos seguidos da mesma câmera fundidos e plano menor que o mínimo absorvido pelo vizinho
 * (o anterior; o próximo quando é o primeiro ou quando só o próximo tem imagem na janela, segundo `canTake`).
 */
function normalizeLine(pieces: readonly Piece[], duration: number, canTake: (camera: PodcastVideoCamera, a: number, b: number) => boolean = () => true): Piece[] {
  const D = r3(duration);
  const sorted = pieces.filter((p) => p.end > p.start).map((p) => ({ ...p, start: snapToFrame(p.start) })).sort((a, b) => a.start - b.start);
  const rebuilt: Piece[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = i === 0 ? 0 : sorted[i]!.start;
    if (start >= D) break;
    const next = sorted[i + 1];
    const end = next && next.start < D ? next.start : D;
    if (end - start > 1e-9) rebuilt.push({ ...sorted[i]!, start, end });
    if (end >= D) break;
  }
  let line = mergeSameCamera(rebuilt);
  const min = PODCAST_VIDEO_RULES.minShotSeconds - 1e-6;
  for (let guard = 0; guard < 100_000 && line.length > 1; guard++) {
    let k = -1;
    for (let i = 0; i < line.length; i++) {
      const len = line[i]!.end - line[i]!.start;
      if (len < min && (k < 0 || len < line[k]!.end - line[k]!.start)) k = i;
    }
    if (k < 0) break;
    const s = line[k]!;
    const prev = line[k - 1];
    const next = line[k + 1];
    const intoPrev = !next || (!!prev && (canTake(prev.camera, s.start, s.end) || !canTake(next.camera, s.start, s.end)));
    if (intoPrev) prev!.end = s.end;
    else next!.start = s.start;
    line.splice(k, 1);
    line = mergeSameCamera(line);
  }
  return line;
}

/* ------------------------------------------------------------------ */
/* Funções                                                             */
/* ------------------------------------------------------------------ */

/**
 * Trechos sintéticos a partir do roteiro, para quando ainda não há áudio (orçamento antes de gravar) e para o modo
 * de demonstração: cada fala dura `caracteres / charsPerSecond` (mínimo 0,6 s), com `gapSeconds` entre falas, e a
 * primeira começa em `leadIn`. As marcas entre colchetes não contam como caracteres falados.
 * Padrões: 15 caracteres por segundo, 0,3 s entre falas, entrada de {@link PODCAST_VIDEO_RULES}.leadInSeconds.
 */
export function syntheticPodcastVideoSegments(
  lines: ReadonlyArray<{ id: string; quem: PodcastVideoSpeaker; texto: string }>,
  opts: { charsPerSecond?: number; gapSeconds?: number; leadIn?: number } = {},
): PodcastVideoSegment[] {
  const cps = opts.charsPerSecond && opts.charsPerSecond > 0 ? opts.charsPerSecond : 15;
  const gap = Math.max(0, opts.gapSeconds ?? 0.3);
  let t = Math.max(0, opts.leadIn ?? PODCAST_VIDEO_RULES.leadInSeconds);
  const out: PodcastVideoSegment[] = [];
  for (const l of lines) {
    const text = l.texto.trim();
    if (!text) continue;
    const dur = Math.max(0.6, spokenText(text).length / cps);
    out.push({ speaker: l.quem, start: r3(t), end: r3(t + dur), falaIds: [l.id], text });
    t += dur + gap;
  }
  return out;
}

/**
 * Vezes de fala a partir dos trechos: ordena por início, corrige sobreposição (um trecho nunca começa antes do fim
 * do anterior: o início é empurrado; trecho que some é descartado), junta trechos seguidos da mesma pessoa com menos
 * de `joinGapSeconds` (padrão 0,35 s) de intervalo, e estima dentro de cada vez os instantes de riso e de fim de
 * frase pela posição do caractere no texto (proporcional ao tempo; marcas entre colchetes não ocupam tempo).
 */
export function buildPodcastVideoTurns(segments: readonly PodcastVideoSegment[], opts: { joinGapSeconds?: number } = {}): PodcastVideoTurn[] {
  const joinGap = opts.joinGapSeconds ?? 0.35;
  const sorted = segments
    .map((s, i) => ({ s, i }))
    .filter(({ s }) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.s.start - b.s.start || a.s.end - b.s.end || a.i - b.i)
    .map(({ s }) => s);
  const turns: PodcastVideoTurn[] = [];
  let prevEnd = -Infinity;
  for (const seg of sorted) {
    const start = Math.max(seg.start, prevEnd);
    if (seg.end - start <= 1e-6) continue; // engolido pelo anterior
    prevEnd = seg.end;
    const ev = textEvents(seg.text);
    const at = (pos: number) => (ev.spoken > 0 ? start + (pos / ev.spoken) * (seg.end - start) : (start + seg.end) / 2);
    const laughs = ev.laughs.map(at);
    const sentenceEnds = ev.ends.map(at);
    const last = turns[turns.length - 1];
    if (last && last.speaker === seg.speaker && start - last.end < joinGap) {
      last.end = seg.end;
      for (const id of seg.falaIds) if (!last.falaIds.includes(id)) last.falaIds.push(id);
      last.text = [last.text, seg.text].filter(Boolean).join(' ');
      last.laughs.push(...laughs);
      last.sentenceEnds.push(...sentenceEnds);
    } else {
      turns.push({ index: turns.length, speaker: seg.speaker, start, end: seg.end, falaIds: [...new Set(seg.falaIds)], text: seg.text, laughs, sentenceEnds });
    }
  }
  return turns.map((t) => ({ ...t, start: r3(t.start), end: r3(t.end), laughs: t.laughs.map(r3), sentenceEnds: t.sentenceEnds.map(r3) }));
}

/**
 * Plano de cortes do episódio. Determinístico para o mesmo (vezes, duração, opções). Regras em
 * {@link PODCAST_VIDEO_RULES}; resumo:
 * 1. a câmera segue quem fala, com o corte de 0,3 a 1 s DEPOIS de a outra pessoa começar;
 * 2. fala curtíssima (até 1,2 s) não ganha câmera: fica como voz fora de quadro;
 * 3. com plano aberto: abertura (até a primeira fala e um pouco além), fecho (o final do episódio), riso (em volta
 *    de cada marca de riso) e virada (intervalos maiores entre vezes de fala), respeitando distância mínima entre
 *    abertos e a fatia máxima do tempo; quando o aberto não acompanha a boca, ele não passa de 1,5 s sobre fala
 *    (vale para riso e virada); quando acompanha e a fatia ainda está abaixo da meta, entra também em trocas de
 *    falante (motivo `fala`), espalhadas pelo episódio;
 * 4. reações: em close longo de quem fala, uma espiada de 1,2 a 2,6 s em quem ouve a cada ~20 s, perto de um fim de
 *    frase, nunca nos primeiros 4 s nem nos últimos 3 s do close;
 * 5. planos seguidos nunca repetem a câmera (são fundidos), nenhum plano tem menos de 1 s (o vizinho absorve), os
 *    planos cobrem [0, duração] sem buraco nem sobreposição e todos os tempos caem em quadros de 25 qps (menos o fim
 *    do último plano, que é exatamente `duration`).
 * Com `coverage`, cada plano só usa câmera com imagem na janela inteira (ver {@link PodcastVideoCutOptions}).
 */
export function planPodcastVideoCuts(turns: readonly PodcastVideoTurn[], duration: number, opts: PodcastVideoCutOptions): PodcastVideoCutPlan {
  const R = PODCAST_VIDEO_RULES;
  const D = Math.max(0, r3(Number.isFinite(duration) ? duration : 0));
  const rng = seededRandom(opts.seed);
  const notes: string[] = [];
  const ts = turns.filter((t) => t.end > t.start && t.start < D).slice().sort((a, b) => a.start - b.start);
  if (D <= 0) {
    return { version: PODCAST_VIDEO_PLAN_VERSION, seed: opts.seed, duration: D, shots: [], stats: podcastVideoCutStats([], ts, D), notes: ['Episódio sem duração: não há o que cortar.'] };
  }

  let line: Piece[];
  if (!ts.length) {
    line = [{ camera: opts.wide ? 'W' : 'A', start: 0, end: D, reason: opts.wide ? 'abertura' : 'fala' }];
  } else {
    // 1. vezes no ar: as que passam do limite de fala fora de quadro, e sempre a primeira
    const onAir = ts.filter((t, i) => i === 0 || t.end - t.start > R.offscreenTurnMaxSeconds);
    // 2. linha de base: a câmera segue quem fala, com o corte atrasado
    line = [];
    let cur: Piece | null = null;
    const changes: PodcastVideoTurn[] = [];
    for (const t of onAir) {
      if (cur && cur.camera === t.speaker) continue;
      let at = 0;
      if (cur) {
        const delay = R.cutDelayMin + rng() * (R.cutDelayMax - R.cutDelayMin);
        at = clamp(Math.min(t.start + delay, t.end - 0.4), cur.start, D);
        cur.end = at;
        line.push(cur);
        changes.push(t);
      }
      cur = { camera: t.speaker, start: at, end: D, reason: 'fala', turnIndex: t.index };
    }
    if (cur) line.push(cur);

    // 3. plano aberto
    if (opts.wide) {
      const wides: Array<{ a: number; b: number; reason: PodcastVideoShotReason; turnIndex?: number }> = [];
      const share = () => mergeWindows(wides.map((w) => [w.a, w.b] as const)).reduce((n, [a, b]) => n + (b - a), 0) / D;
      const speech = (a: number, b: number) => ts.reduce((n, t) => n + overlap(a, b, t.start, t.end), 0);
      const maxSpeech = 1.5;
      /** sem sincronia labial: encolhe a janela em volta do núcleo [c0, c1] até cobrir no máximo 1,5 s de fala */
      const limitSpeech = (a: number, b: number, c0: number, c1: number): [number, number] | null => {
        if (opts.wideSyncsLips) return [a, b];
        const step = 1 / PODCAST_VIDEO_FPS;
        for (let guard = 0; guard < 10_000 && speech(a, b) > maxSpeech + 1e-6; guard++) {
          const before = speech(a, Math.max(a, c0));
          const after = speech(Math.min(b, c1), b);
          if (before >= after && a < c0) a = Math.min(c0, a + step);
          else if (b > c1) b = Math.max(c1, b - step);
          else if (a < c0) a = Math.min(c0, a + step);
          else break;
        }
        return speech(a, b) > maxSpeech + 1e-6 ? null : [a, b];
      };
      const tryAdd = (c: { a: number; b: number; reason: PodcastVideoShotReason; turnIndex?: number } | null) => {
        if (!c || c.b - c.a < R.wideMinSeconds - 1e-6) return false;
        for (const w of wides) if (Math.max(c.a - w.b, w.a - c.b) < R.wideMinGapSeconds) return false;
        if (share() + (c.b - c.a) / D > R.wideMaxShare + 1e-9) return false;
        wides.push(c);
        return true;
      };

      // (a) abertura e (b) fecho entram sempre
      const first = ts[0]!;
      const last = ts[ts.length - 1]!;
      const slack = opts.wideSyncsLips ? 1.4 : 0.6;
      wides.push({ a: 0, b: Math.min(D, Math.max(R.openingWideSeconds, first.start + slack)), reason: 'abertura', turnIndex: first.index });
      if (D >= 12) {
        let a = D - R.closingWideSeconds;
        if (!opts.wideSyncsLips) a = Math.max(a, Math.min(D, last.end) - 1.5);
        if (D - a >= R.minShotSeconds) wides.push({ a, b: D, reason: 'fecho' });
      }

      // (c) risos, na ordem do tempo
      const laughs: Array<{ w: [number, number] | null; reason: PodcastVideoShotReason; turnIndex: number }> = [];
      for (const t of ts) {
        for (const L of t.laughs) {
          const len = R.wideMinSeconds + rng() * 1.5;
          const a = Math.max(0, L - len / 2);
          laughs.push({ w: limitSpeech(a, Math.min(D, a + len), L, L), reason: 'riso', turnIndex: t.index });
        }
      }
      for (const c of laughs) {
        if (share() >= R.wideTargetShare) break;
        if (c.w) tryAdd({ a: c.w[0], b: c.w[1], reason: c.reason, turnIndex: c.turnIndex });
      }

      // (d) viradas: os maiores intervalos entre vezes de fala primeiro
      const gaps: Array<{ g0: number; g1: number; turnIndex: number }> = [];
      for (let i = 0; i + 1 < ts.length; i++) {
        const g0 = ts[i]!.end;
        const g1 = ts[i + 1]!.start;
        if (g1 - g0 >= 0.5) gaps.push({ g0, g1, turnIndex: ts[i + 1]!.index });
      }
      gaps.sort((x, y) => (y.g1 - y.g0) - (x.g1 - x.g0) || x.g0 - y.g0);
      for (const g of gaps) {
        const len = 3 + rng() * 2;
        if (share() >= R.wideTargetShare) continue;
        const a = Math.max(0, g.g0 - 0.8);
        const w = limitSpeech(a, Math.min(D, a + len), g.g0, g.g1);
        if (w) tryAdd({ a: w[0], b: w[1], reason: 'virada', turnIndex: g.turnIndex });
      }

      // (e) trocas de falante (só com sincronia labial), espalhadas: primeiro a mais longe dos abertos já aceitos
      if (opts.wideSyncsLips) {
        const pending = changes.map((t) => ({ a: Math.max(0, t.start - 1), b: Math.min(D, t.start + 2.5), reason: 'fala' as PodcastVideoShotReason, turnIndex: t.index }));
        while (pending.length && share() < R.wideTargetShare) {
          let best = -1;
          let bestDist = -Infinity;
          for (let i = 0; i < pending.length; i++) {
            const c = pending[i]!;
            const dist = wides.reduce((m, w) => Math.min(m, Math.max(c.a - w.b, w.a - c.b)), Infinity);
            if (dist > bestDist + 1e-9) {
              bestDist = dist;
              best = i;
            }
          }
          const [c] = pending.splice(best, 1);
          tryAdd(c!);
        }
      }

      for (const w of wides) line = paint(line, { camera: 'W', start: w.a, end: w.b, reason: w.reason, turnIndex: w.turnIndex });
    }
    line = normalizeLine(line, D);

    // 4. reações de quem ouve nos closes longos
    if (opts.reactions) {
      const adds: Piece[] = [];
      for (const p of line) {
        if (p.camera === 'W') continue;
        const len = p.end - p.start;
        if (len <= R.reactionMinShotSeconds) continue;
        const n = Math.max(1, Math.floor(len / R.reactionEverySeconds));
        const ends = ts.filter((t) => t.speaker === p.camera).flatMap((t) => t.sentenceEnds).filter((e) => e > p.start && e < p.end);
        let prevEnd = -Infinity;
        for (let i = 0; i < n; i++) {
          let target = p.start + (len * (i + 1)) / (n + 1);
          let near: number | undefined;
          for (const e of ends) if (Math.abs(e - target) <= 3 && (near === undefined || Math.abs(e - target) < Math.abs(near - target))) near = e;
          if (near !== undefined) target = near + 0.2;
          const rd = R.reactionMinSeconds + rng() * (R.reactionMaxSeconds - R.reactionMinSeconds);
          const lo = p.start + R.reactionHeadGuard;
          const hi = p.end - R.reactionTailGuard - rd;
          if (hi < lo) continue;
          target = clamp(target, lo, hi);
          if (target < prevEnd + R.reactionHeadGuard) continue;
          const turn = ts.find((t) => t.start <= target && t.end > target);
          adds.push({ camera: otherOf(p.camera), start: target, end: target + rd, reason: 'reacao', turnIndex: turn?.index ?? p.turnIndex });
          prevEnd = target + rd;
        }
      }
      for (const a of adds) line = paint(line, a);
      line = normalizeLine(line, D);
    }
  }
  line = normalizeLine(line, D);

  // 6. reedição com a cobertura de imagem que já existe
  let missing = 0;
  if (opts.coverage) {
    const cov = { A: mergeWindows(opts.coverage.A ?? []), B: mergeWindows(opts.coverage.B ?? []) };
    const needBoth = opts.wideNeedsBoth ?? true;
    const has = (sp: PodcastVideoSpeaker, a: number, b: number) => cov[sp].some(([x, y]) => x <= a + COVER_EPS && y >= b - COVER_EPS);
    const ok = (cam: PodcastVideoCamera, a: number, b: number) => (cam === 'W' ? opts.wide && (!needBoth || (has('A', a, b) && has('B', a, b))) : has(cam, a, b));
    const speaking = (sp: PodcastVideoSpeaker, a: number, b: number) => ts.filter((t) => t.speaker === sp).reduce((n, t) => n + overlap(a, b, t.start, t.end), 0);
    const pick = (p: Piece): Piece => {
      if (ok(p.camera, p.start, p.end)) return p;
      const order: PodcastVideoCamera[] = p.camera === 'W'
        ? (speaking('A', p.start, p.end) >= speaking('B', p.start, p.end) ? ['A', 'B'] : ['B', 'A'])
        : [otherOf(p.camera), 'W'];
      for (const c of order) {
        if (ok(c, p.start, p.end)) return { ...p, camera: c, reason: c !== 'W' && p.reason === 'fala' && p.camera !== 'W' ? 'reacao' : p.reason };
      }
      return p;
    };
    for (let pass = 0; pass < 3; pass++) {
      const before = JSON.stringify(line);
      line = normalizeLine(line.map(pick), D, ok);
      if (JSON.stringify(line) === before) break;
    }
    missing = line.filter((p) => !ok(p.camera, p.start, p.end)).length;
  }

  const shots: PodcastVideoShot[] = line.map((p, index) => ({
    index,
    camera: p.camera,
    start: r3(p.start),
    end: r3(p.end),
    reason: p.reason,
    ...(p.turnIndex !== undefined ? { turnIndex: p.turnIndex } : {}),
  }));
  const stats = podcastVideoCutStats(shots, ts, D);

  // 7. avisos em português simples
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  if (!opts.wide) notes.push('Sem plano aberto: o episódio fica o tempo todo nos closes dos apresentadores.');
  else if (stats.wideShare < 0.1 || stats.wideShare > R.wideMaxShare) notes.push(`O plano aberto ficou em ${pct(stats.wideShare)} do tempo (o recomendado é de 10% a ${pct(R.wideMaxShare)}).`);
  if (ts.length && (stats.speakerCloseShare < R.speakerCloseMinShare || stats.speakerCloseShare > R.speakerCloseMaxShare)) {
    notes.push(`A câmera em quem está falando ficou em ${pct(stats.speakerCloseShare)} do tempo (o recomendado é de ${pct(R.speakerCloseMinShare)} a ${pct(R.speakerCloseMaxShare)}).`);
  }
  if (missing) notes.push(`${missing === 1 ? '1 trecho ficou' : `${missing} trechos ficaram`} sem imagem gravada para a câmera escolhida: será preciso gerar tomadas novas para esses trechos.`);

  return { version: PODCAST_VIDEO_PLAN_VERSION, seed: opts.seed, duration: D, shots, stats, notes };
}

/**
 * Medidas de um plano de cortes (fatias do tempo por tipo de plano, mediana, plano mais longo). Num plano A/B, o
 * tempo em que a OUTRA pessoa está falando conta como reação; o resto (inclusive silêncio) como close de quem fala.
 */
export function podcastVideoCutStats(shots: readonly PodcastVideoShot[], turns: readonly PodcastVideoTurn[], duration: number): PodcastVideoCutStats {
  const D = duration > 0 ? duration : shots.reduce((m, s) => Math.max(m, s.end), 0);
  let wide = 0;
  let reaction = 0;
  let close = 0;
  const lens: number[] = [];
  for (const s of shots) {
    const len = Math.max(0, s.end - s.start);
    lens.push(len);
    if (s.camera === 'W') {
      wide += len;
      continue;
    }
    const other = otherOf(s.camera);
    const o = Math.min(len, turns.filter((t) => t.speaker === other).reduce((n, t) => n + overlap(s.start, s.end, t.start, t.end), 0));
    reaction += o;
    close += len - o;
  }
  lens.sort((a, b) => a - b);
  const mid = Math.floor(lens.length / 2);
  const median = lens.length === 0 ? 0 : lens.length % 2 ? lens[mid]! : (lens[mid - 1]! + lens[mid]!) / 2;
  const share = (x: number) => (D > 0 ? r4(x / D) : 0);
  return {
    duration: r3(D),
    shots: shots.length,
    reactions: shots.filter((s) => s.reason === 'reacao').length,
    wides: shots.filter((s) => s.camera === 'W').length,
    speakerCloseShare: share(close),
    reactionShare: share(reaction),
    wideShare: share(wide),
    medianShotSeconds: r3(median),
    longestShotSeconds: r3(lens[lens.length - 1] ?? 0),
  };
}

/**
 * Parte a janela [a, b] em tomadas de até `max` s: cada corte cai no início de um plano em que a pessoa está fora do
 * ar (`cuts`), o mais perto possível de cada múltiplo do limite; sem um ponto assim, no limite. As partes se
 * sobrepõem 0,5 s.
 */
function splitWindow(a: number, b: number, cuts: readonly number[], max: number, minTake: number): Array<[number, number]> {
  const OVERLAP = 0.5;
  const parts: Array<[number, number]> = [];
  let from = a;
  for (let guard = 0; guard < 10_000 && b - from > max + 1e-9; guard++) {
    const lim = from + max - OVERLAP;
    const target = Math.min(lim, a + max * (parts.length + 1));
    let x: number | undefined;
    for (const c of cuts) {
      if (c <= from + minTake || c > lim || c >= b - minTake) continue;
      if (x === undefined || Math.abs(c - target) < Math.abs(x - target)) x = c;
    }
    if (x === undefined) x = Math.max(from + minTake, Math.min(lim, b - minTake));
    if (x <= from) x = lim;
    parts.push([from, Math.min(b, x + OVERLAP)]);
    from = x;
  }
  parts.push([from, b]);
  return parts;
}

/**
 * Tomadas a gerar para cobrir um plano de cortes:
 * - `tracks`: cada apresentador cobre [0, duração]; acima de `maxTakeSeconds` a faixa é partida no início de um
 *   plano em que essa pessoa NÃO está no ar (close da outra), o mais perto possível de cada múltiplo do limite, com
 *   0,5 s de sobreposição entre as partes; sem um ponto assim, parte no limite mesmo;
 * - `clips`: para cada apresentador, as janelas em que ele aparece (o close dele; e o aberto, quando
 *   `wideNeedsBoth`), com folga de `padSeconds` de cada lado, fundidas quando ficam a menos de `mergeGapSeconds`,
 *   esticadas até `minTakeSeconds`, limitadas a [0, duração] e partidas em `maxTakeSeconds`.
 * Os ids são estáveis: `A-000`, `A-001`, `B-000`… na ordem do tempo. A lista sai com as de A primeiro.
 */
export function planPodcastVideoTakes(plan: Pick<PodcastVideoCutPlan, 'shots' | 'duration'>, opts: PodcastVideoTakeOptions): PodcastVideoTakePlan[] {
  const D = Math.max(0, r3(plan.duration));
  const max = Math.max(1, opts.maxTakeSeconds ?? PODCAST_VIDEO_TAKE_DEFAULTS.maxTakeSeconds);
  const pad = Math.max(0, opts.padSeconds ?? PODCAST_VIDEO_TAKE_DEFAULTS.padSeconds);
  const mergeGap = Math.max(0, opts.mergeGapSeconds ?? PODCAST_VIDEO_TAKE_DEFAULTS.mergeGapSeconds);
  const minTake = Math.min(D, Math.max(0, opts.minTakeSeconds ?? PODCAST_VIDEO_TAKE_DEFAULTS.minTakeSeconds));
  const out: PodcastVideoTakePlan[] = [];
  if (D <= 0) return out;
  for (const P of ['A', 'B'] as const) {
    const other = otherOf(P);
    const cuts = plan.shots.filter((s) => s.camera === other).map((s) => s.start);
    let wins: Array<[number, number]>;
    if (opts.method === 'tracks') {
      wins = [[0, D]];
    } else {
      const raw = plan.shots
        .filter((s) => s.camera === P || (opts.wideNeedsBoth && s.camera === 'W'))
        .map((s) => [Math.max(0, s.start - pad), Math.min(D, s.end + pad)] as [number, number]);
      wins = mergeWindows(raw, mergeGap).map(([a, b]) => {
        if (b - a >= minTake) return [a, b] as [number, number];
        const need = minTake - (b - a);
        let x = a - need / 2;
        let y = b + need / 2;
        if (x < 0) {
          y -= x;
          x = 0;
        }
        if (y > D) {
          x = Math.max(0, x - (y - D));
          y = D;
        }
        return [x, y] as [number, number];
      });
      wins = mergeWindows(wins);
    }
    const pieces = wins.flatMap(([a, b]) => splitWindow(a, b, cuts, max, minTake)).sort((x, y) => x[0] - y[0]);
    pieces.forEach(([a, b], i) => out.push({ id: `${P}-${String(i).padStart(3, '0')}`, presenter: P, from: r3(a), to: r3(b) }));
  }
  return out;
}

/** Janelas de cobertura por apresentador a partir das tomadas (fundidas e ordenadas), para `coverage` na reedição. */
export function podcastVideoCoverage(takes: ReadonlyArray<Pick<PodcastVideoTakePlan, 'presenter' | 'from' | 'to'>>): Record<PodcastVideoSpeaker, Array<[number, number]>> {
  const of = (p: PodcastVideoSpeaker) => mergeWindows(takes.filter((t) => t.presenter === p).map((t) => [t.from, t.to] as const)).map(([a, b]) => [r3(a), r3(b)] as [number, number]);
  return { A: of('A'), B: of('B') };
}

/**
 * Janelas em que `speaker` fala dentro de [from, to] (para silenciar todo o resto no áudio que vai ao HeyGen: o
 * avatar só mexe a boca com a própria voz). Cada janela leva `padSeconds` (padrão 0,06 s) de cada lado, sem invadir
 * a vez de fala vizinha da outra pessoa, e janelas coladas são fundidas. Tempos na linha do tempo do episódio.
 */
export function speakerWindows(turns: readonly PodcastVideoTurn[], speaker: PodcastVideoSpeaker, range: { from: number; to: number }, padSeconds = 0.06): Array<[number, number]> {
  const sorted = turns.filter((t) => t.end > t.start).slice().sort((a, b) => a.start - b.start);
  const others = sorted.filter((t) => t.speaker !== speaker);
  const wins: Array<[number, number]> = [];
  for (const t of sorted) {
    if (t.speaker !== speaker || t.end <= range.from || t.start >= range.to) continue;
    const prevOther = others.filter((o) => o.end <= t.start + 1e-9).reduce((m, o) => Math.max(m, o.end), -Infinity);
    const nextOther = others.filter((o) => o.start >= t.end - 1e-9).reduce((m, o) => Math.min(m, o.start), Infinity);
    const a = Math.max(t.start - padSeconds, Math.min(t.start, prevOther), range.from);
    const b = Math.min(t.end + padSeconds, Math.max(t.end, nextOther), range.to);
    if (b > a) wins.push([a, b]);
  }
  return mergeWindows(wins).map(([a, b]) => [r3(a), r3(b)] as [number, number]);
}

/** Orçamento em dólares (6 casas): áudio por caractere, vídeo de avatar e clipe da dupla por segundo. */
export function quotePodcastVideo(input: PodcastVideoQuoteInput): PodcastVideoQuote {
  const audioUsd = r6((Math.max(0, input.chargedChars) / 1000) * input.prices.elevenLabsUsdPer1kChars);
  const videoUsd = r6(Math.max(0, input.takeSeconds) * input.prices.heygenUsdPerSecond);
  const wideUsd = r6(Math.max(0, input.wideBankSeconds) * input.prices.heygenCinematicUsdPerSecond);
  return { audioUsd, videoUsd, wideUsd, totalUsd: r6(audioUsd + videoUsd + wideUsd) };
}

/** Soma dos segundos de um conjunto de tomadas. */
export function podcastVideoTakeSeconds(takes: ReadonlyArray<Pick<PodcastVideoTakePlan, 'from' | 'to'>>): number {
  return Math.round(takes.reduce((n, t) => n + Math.max(0, t.to - t.from), 0) * 1000) / 1000;
}
