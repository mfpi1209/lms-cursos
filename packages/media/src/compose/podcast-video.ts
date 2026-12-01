import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import path from 'node:path';
import satori from 'satori';
import { ffprobe, runFfmpeg, sec } from './ffmpeg';
import { LOUDNESS_TARGET, loudnormSecondPass, measureLoudness } from './loudness';
import { rasterizeSvg } from './raster';
import { clampText, loadSlideFonts } from './slides';

/**
 * Editor do podcast em VÍDEO (ffmpeg, tudo local e sem custo): o áudio-mestre com o silêncio de entrada e de saída,
 * o áudio de cada tomada (só a voz de quem está na câmera; o resto em silêncio) e a montagem do episódio pelo plano
 * de cortes (close de cada apresentador, plano aberto em tela dividida ou com o clipe da dupla, letreiros por cima).
 *
 * Os tipos daqui são estruturais (este pacote não depende de `@lms/course-schema`): quem chama passa os planos e as
 * tomadas calculados lá.
 */

export const PODCAST_VIDEO_SIZE = { width: 1920, height: 1080, fps: 25 } as const;

/** áudio de trabalho: 44,1 kHz, mono, s16 */
const SR = 44100;
const BYTES_PER_SAMPLE = 2;

const num = (s: string | undefined) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
const r6 = (n: number) => Math.round(n * 1_000_000) / 1_000_000;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export interface PodcastMasterResult {
  /** duração do áudio-mestre (s), já com o silêncio de entrada e de saída */
  durationSeconds: number;
  /** onde cada parte começa no áudio-mestre (s), na ordem das partes */
  partOffsets: number[];
  /** duração de cada parte (s) */
  partDurations: number[];
  inputI: number | null;
  outputI: number | null;
}

/** Decodifica `input` para PCM cru (s16le, 44,1 kHz, mono) em `output`; devolve o número de amostras. */
async function decodeToPcm(input: string, output: string, range?: { from: number; seconds: number }): Promise<number> {
  const seek = range ? ['-ss', sec(range.from), '-t', sec(range.seconds)] : [];
  await runFfmpeg([...seek, '-i', input, '-vn', '-ac', '1', '-ar', String(SR), '-f', 's16le', '-c:a', 'pcm_s16le', output], { timeoutMs: 10 * 60 * 1000 });
  return Math.floor((await stat(output)).size / BYTES_PER_SAMPLE);
}

/** Escreve um PCM cru com `leadSamples` de silêncio, os arquivos na ordem e `tailSamples` de silêncio. */
async function concatPcm(output: string, leadSamples: number, files: string[], tailSamples: number): Promise<void> {
  const out = createWriteStream(output);
  let failed: Error | null = null;
  out.on('error', (e) => (failed = e));
  const write = (b: Buffer) => new Promise<void>((resolve) => (out.write(b) ? resolve() : out.once('drain', () => resolve())));
  const silence = async (n: number) => {
    const chunk = Buffer.alloc(Math.min(n, SR) * BYTES_PER_SAMPLE);
    for (let left = n; left > 0; left -= SR) await write(left >= SR ? chunk : chunk.subarray(0, left * BYTES_PER_SAMPLE));
  };
  await silence(leadSamples);
  for (const f of files) await write(await readFile(f));
  await silence(tailSamples);
  await new Promise<void>((resolve) => out.end(() => resolve()));
  if (failed) throw failed;
}

/**
 * Áudio-mestre do episódio: `leadInSeconds` de silêncio, as partes na ordem, `tailOutSeconds` de silêncio; volume
 * nivelado (loudnorm em duas passadas com ganho LINEAR, que não muda o tempo: os tempos de cada fala continuam
 * valendo). Grava `outputWav` (44,1 kHz, mono, s16; é o que a montagem e as tomadas usam) e `outputMp3` (128 kbps).
 * `partOffsets` vem da duração exata de cada parte decodificada (em amostras), não da duração declarada do MP3.
 * Áudio todo em silêncio (modo de demonstração) não é nivelado. O WAV sai com exatamente o número de amostras da
 * soma (o nivelamento é aparado/completado para não mexer na duração).
 */
export async function buildPodcastMaster(opts: { parts: string[]; outputWav: string; outputMp3: string; leadInSeconds: number; tailOutSeconds: number }): Promise<PodcastMasterResult> {
  if (!opts.parts.length) throw new Error('nenhuma parte de áudio para o áudio-mestre');
  const base = opts.outputWav.replace(/(\.[a-z0-9]+)?$/i, '');
  const pcms = opts.parts.map((_, i) => `${base}.part${i}.pcm`);
  const joined = `${base}.joined.pcm`;
  const joinedWav = `${base}.joined.wav`;
  try {
    const samples: number[] = [];
    for (const [i, p] of opts.parts.entries()) {
      const n = await decodeToPcm(p, pcms[i]!);
      if (n <= 0) throw new Error(`parte ${i + 1} do áudio sem som legível (${path.basename(p)})`);
      samples.push(n);
    }
    const lead = Math.round(Math.max(0, opts.leadInSeconds) * SR);
    const tail = Math.round(Math.max(0, opts.tailOutSeconds) * SR);
    await concatPcm(joined, lead, pcms, tail);
    const total = lead + samples.reduce((a, b) => a + b, 0) + tail;
    const raw = ['-f', 's16le', '-ar', String(SR), '-ac', '1', '-i', joined];

    // o nivelamento mede um WAV provisório (measureLoudness não lê PCM cru)
    await runFfmpeg([...raw, '-c:a', 'pcm_s16le', joinedWav], { timeoutMs: 10 * 60 * 1000 });
    const measure = await measureLoudness(joinedWav, LOUDNESS_TARGET);
    const inputI = num(measure?.input_i);
    const level = measure && inputI !== null && inputI > -70 ? `${loudnormSecondPass(measure, LOUDNESS_TARGET)},` : '';
    // ganho linear e depois a duração exata, em amostras
    const filter = `${level}aresample=${SR},aformat=sample_fmts=s16:channel_layouts=mono,apad=whole_len=${total},atrim=end_sample=${total}`;
    await runFfmpeg([...raw, '-af', filter, '-c:a', 'pcm_s16le', '-ar', String(SR), '-ac', '1', opts.outputWav], { timeoutMs: 10 * 60 * 1000 });
    await runFfmpeg(['-i', opts.outputWav, '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', String(SR), '-ac', '1', opts.outputMp3], { timeoutMs: 10 * 60 * 1000 });
    const after = level ? await measureLoudness(opts.outputWav, LOUDNESS_TARGET) : null;
    const partOffsets: number[] = [];
    let at = lead;
    for (const n of samples) {
      partOffsets.push(r6(at / SR));
      at += n;
    }
    return {
      durationSeconds: r6(total / SR),
      partOffsets,
      partDurations: samples.map((n) => r6(n / SR)),
      inputI,
      outputI: num(after?.input_i) ?? inputI,
    };
  } finally {
    await Promise.all([...pcms, joined, joinedWav].map((f) => rm(f, { force: true })));
  }
}

/** Ganho (0 a 1) no instante `t` (s, relativo à janela): 1 dentro de `keep`, rampas de `ramp` s do lado de fora. */
function keepGain(t: number, keep: ReadonlyArray<readonly [number, number]>, ramp: number): number {
  let g = 0;
  for (const [a, b] of keep) {
    if (t < a - ramp || t > b + ramp) continue;
    const v = t < a ? (t - (a - ramp)) / ramp : t > b ? (b + ramp - t) / ramp : 1;
    if (v > g) g = v;
    if (g >= 1) return 1;
  }
  return g;
}

/**
 * Áudio de UMA tomada: a janela [from, to] do áudio-mestre com tudo o que está FORA das janelas `keep` em silêncio
 * (rampas de 15 ms nas bordas para não estalar). `keep` está na linha do tempo do episódio. Saída MP3 44,1 kHz mono
 * 128 kbps com exatamente `to - from` segundos (é o áudio que o avatar do HeyGen vai dublar); janela que passa do fim
 * do mestre é completada com silêncio.
 */
export async function cutSpeakerAudio(opts: { master: string; output: string; from: number; to: number; keep: ReadonlyArray<readonly [number, number]> }): Promise<{ durationSeconds: number }> {
  const from = Math.max(0, opts.from);
  const seconds = opts.to - from;
  if (!(seconds > 0)) throw new Error(`janela de áudio vazia (${opts.from}–${opts.to} s)`);
  const total = Math.round(seconds * SR);
  const pcmPath = opts.output.replace(/(\.[a-z0-9]+)?$/i, '.cut.pcm');
  try {
    await decodeToPcm(opts.master, pcmPath, { from, seconds });
    const got = await readFile(pcmPath);
    const out = Buffer.alloc(total * BYTES_PER_SAMPLE);
    got.copy(out, 0, 0, Math.min(got.length - (got.length % 2), out.length));
    const keep = opts.keep.map(([a, b]) => [a - from, b - from] as const).filter(([a, b]) => b > 0 && a < seconds && b > a);
    const ramp = 0.015;
    for (let i = 0; i < total; i++) {
      const g = keep.length ? keepGain(i / SR, keep, ramp) : 0;
      if (g >= 1) continue;
      out.writeInt16LE(Math.round(out.readInt16LE(i * 2) * g), i * 2);
    }
    await writeFile(pcmPath, out);
    await runFfmpeg(['-f', 's16le', '-ar', String(SR), '-ac', '1', '-i', pcmPath, '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', String(SR), '-ac', '1', opts.output], { timeoutMs: 10 * 60 * 1000 });
    return { durationSeconds: r3(total / SR) };
  } finally {
    await rm(pcmPath, { force: true });
  }
}

export interface RenderShot {
  camera: 'A' | 'B' | 'W';
  start: number;
  end: number;
}

export interface RenderTake {
  presenter: 'A' | 'B';
  /** janela do episódio que o arquivo cobre: o quadro do instante `t` do episódio está em `t - from` no arquivo */
  from: number;
  to: number;
  file: string;
}

export interface RenderWide {
  source: 'split' | 'bank' | 'none';
  /** `bank`: clipes mudos da dupla (usados em rodízio, de trechos diferentes) */
  clips?: string[];
  /** `split`: posição horizontal (0 a 1) do rosto em cada close, para o recorte de meia tela (padrão 0,5) */
  focusX?: { A: number; B: number };
}

export interface RenderOverlays {
  /** PNG 1920x1080 transparente com o letreiro da pergunta; fica de `titleFrom` a `titleUntil` (s), com fusão curta */
  titlePng?: string;
  titleFrom?: number;
  titleUntil?: number;
  /** PNG 1920x1080 transparente que fica o episódio inteiro (aviso de IA, marca) */
  alwaysPngs?: string[];
}

/** fusão do letreiro na entrada e na saída (s) */
const TITLE_FADE = 0.3;

/** Roda `fn` sobre os itens com no máximo `limit` ao mesmo tempo (na ordem de início). */
async function pool<T>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  let failed: unknown = null;
  const worker = async () => {
    while (next < items.length && !failed) {
      const i = next++;
      try {
        await fn(items[i]!, i);
      } catch (e) {
        failed = failed ?? e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  if (failed) throw failed;
}

/**
 * Monta o episódio: para cada plano, o trecho correspondente da tomada do apresentador (close em tela cheia), ou o
 * plano aberto (tela dividida com os dois closes, A à esquerda e B à direita; ou um trecho do clipe da dupla), tudo
 * em 1920x1080 a 25 qps, sem o som das tomadas; por cima vai o áudio-mestre inteiro (AAC) e os letreiros.
 * - a duração de cada plano é exata em quadros (os tempos já vêm em quadros de 25 qps) e a soma bate com `duration`
 *   (erro de no máximo 1 quadro quando `duration` não cai num quadro);
 * - um plano de câmera A/B usa a tomada que cobre a janela INTEIRA; sem tomada que cubra tudo, usa a de maior
 *   sobreposição e congela o primeiro/último quadro dela para completar (melhor um quadro parado que falhar a
 *   montagem). Só é erro quando o apresentador não tem NENHUMA tomada;
 * - `split` pede tomadas dos dois (com a mesma regra de congelar); `bank` sem clipes e `none` com plano W são erro;
 * - tomadas de tamanhos e qps diferentes são normalizadas (preenche e recorta, 25 qps, pixel quadrado, yuv420p);
 * - cada plano é codificado num intermediário (com os letreiros já por cima) e os intermediários são emendados sem
 *   recodificar;
 * - saída MP4 H.264 (yuv420p, faststart) + AAC 48 kHz.
 */
export async function renderPodcastVideo(opts: {
  master: string;
  duration: number;
  shots: readonly RenderShot[];
  takes: readonly RenderTake[];
  wide: RenderWide;
  overlays?: RenderOverlays;
  output: string;
  /** pasta temporária para os planos intermediários */
  workDir: string;
  /** `fast` para a prévia e os testes (ultrafast, 1280x720); `final` para o episódio (padrão) */
  quality?: 'fast' | 'final';
}): Promise<{ durationSeconds: number; shots: number }> {
  const fps = PODCAST_VIDEO_SIZE.fps;
  const fast = opts.quality === 'fast';
  const W = fast ? 1280 : PODCAST_VIDEO_SIZE.width;
  const H = fast ? 720 : PODCAST_VIDEO_SIZE.height;
  const enc = fast ? ['-preset', 'ultrafast', '-crf', '26'] : ['-preset', 'veryfast', '-crf', '20'];
  if (!(opts.duration > 0)) throw new Error('episódio sem duração para montar');
  if (!opts.shots.length) throw new Error('plano de cortes vazio');
  const totalFrames = Math.max(1, Math.round(opts.duration * fps));

  // fronteiras em quadros: contínuas, de 0 ao fim do episódio
  const sorted = [...opts.shots].sort((a, b) => a.start - b.start);
  const bounds = sorted.map((s, i) => (i === 0 ? 0 : Math.min(totalFrames, Math.max(0, Math.round(s.start * fps)))));
  bounds.push(totalFrames);
  const jobs = sorted
    .map((s, i) => ({ camera: s.camera, f0: bounds[i]!, f1: Math.max(bounds[i]!, bounds[i + 1]!) }))
    .filter((j) => j.f1 > j.f0);
  if (jobs.some((j) => j.camera === 'W')) {
    if (opts.wide.source === 'none') throw new Error('plano aberto no plano de cortes, mas o episódio está sem plano aberto (none)');
    if (opts.wide.source === 'bank' && !opts.wide.clips?.length) throw new Error('plano aberto com clipe da dupla, mas nenhum clipe foi dado');
  }

  const durations = new Map<string, number>();
  const fileDuration = async (f: string) => {
    if (!durations.has(f)) {
      const p = await ffprobe(f);
      durations.set(f, p.videoDurationSeconds ?? p.durationSeconds);
    }
    return durations.get(f)!;
  };

  /** tomada do apresentador para [a, b]: a que cobre tudo; senão a de maior sobreposição (congela o que faltar) */
  const pickTake = (who: 'A' | 'B', a: number, b: number, shotNo: number): RenderTake => {
    const mine = opts.takes.filter((t) => t.presenter === who && t.to > t.from);
    if (!mine.length) throw new Error(`nenhuma tomada do apresentador ${who} para o plano ${shotNo + 1} (${a.toFixed(2)}–${b.toFixed(2)} s)`);
    const full = mine.find((t) => t.from <= a + 1e-3 && t.to >= b - 1e-3);
    if (full) return full;
    const ov = (t: RenderTake) => Math.min(b, t.to) - Math.max(a, t.from);
    // sem sobreposição nenhuma: a mais próxima no tempo
    return [...mine].sort((x, y) => ov(y) - ov(x) || x.from - y.from)[0]!;
  };

  /** entrada e filtro de um close: o trecho [a, b] do episódio na tomada, normalizado para w x h, congelando bordas */
  const closeInput = async (take: RenderTake, a: number, b: number) => {
    const dur = b - a;
    const fileDur = await fileDuration(take.file);
    let ss = a - take.from;
    let padStart = 0;
    if (ss < 0) {
      padStart = -ss;
      ss = 0;
    }
    // o arquivo pode ser mais curto que a janela declarada: nunca procure depois do último quadro
    const maxSs = Math.max(0, fileDur - 2 / fps);
    if (ss > maxSs) ss = maxSs;
    padStart = Math.min(padStart, dur);
    return { args: ['-ss', sec(ss), '-i', take.file], padStart };
  };

  const norm = (w: number, h: number) => `fps=${fps},scale=${w}:${h}:force_original_aspect_ratio=increase:flags=bicubic,crop=${w}:${h},setsar=1`;
  const freeze = (padStart: number, dur: number) => `tpad=start_mode=clone:start_duration=${sec(padStart)}:stop_mode=clone:stop_duration=${sec(dur + 1)}`;

  const ov = opts.overlays ?? {};
  const always = (ov.alwaysPngs ?? []).filter(Boolean);
  const titleFrom = ov.titleFrom ?? 0;
  const titleUntil = ov.titleUntil ?? opts.duration;
  await mkdir(opts.workDir, { recursive: true });
  const files = jobs.map((_, i) => path.join(opts.workDir, `plano-${String(i).padStart(4, '0')}.mp4`));
  let wideCount = 0;
  const wideIndex = jobs.map((j) => (j.camera === 'W' ? wideCount++ : -1));

  const renderShot = async (job: (typeof jobs)[number], i: number) => {
    const a = job.f0 / fps;
    const b = job.f1 / fps;
    const dur = b - a;
    const frames = job.f1 - job.f0;
    const args: string[] = [];
    const filters: string[] = [];
    let n = 0;
    if (job.camera === 'A' || job.camera === 'B') {
      const inp = await closeInput(pickTake(job.camera, a, b, i), a, b);
      args.push(...inp.args);
      filters.push(`[${n++}:v]${norm(W, H)},${freeze(inp.padStart, dur)}[base]`);
    } else if (opts.wide.source === 'split') {
      const half = Math.round(W / 2 / 2) * 2;
      for (const who of ['A', 'B'] as const) {
        const inp = await closeInput(pickTake(who, a, b, i), a, b);
        args.push(...inp.args);
        const focus = Math.min(1, Math.max(0, opts.wide.focusX?.[who] ?? 0.5));
        const x = Math.round(Math.min(W - half, Math.max(0, focus * W - half / 2)));
        filters.push(`[${n++}:v]${norm(W, H)},crop=${half}:${H}:${x}:0,${freeze(inp.padStart, dur)}[h${who}]`);
      }
      filters.push(`[hA][hB]hstack=inputs=2,scale=${W}:${H},setsar=1,drawbox=x=${half - 1}:y=0:w=3:h=${H}:color=0x0B0D14@0.85:t=fill[base]`);
    } else {
      const clips = opts.wide.clips!;
      const k = wideIndex[i]!;
      const clip = clips[k % clips.length]!;
      const clipDur = await fileDuration(clip);
      const avail = Math.max(0, clipDur - dur - 0.1);
      // rodízio: clipe e ponto de início diferentes a cada plano aberto
      const offset = avail > 0 ? (((k * 0.618034 + 0.137) % 1) * avail) : 0;
      args.push(...(dur > clipDur - 0.05 ? ['-stream_loop', '-1'] : []), '-ss', sec(offset), '-i', clip);
      filters.push(`[${n++}:v]${norm(W, H)},${freeze(0, dur)}[base]`);
    }
    let cur = 'base';
    if (ov.titlePng && titleUntil > a && titleFrom < b && titleUntil > titleFrom) {
      // o letreiro vive no tempo do EPISÓDIO (fusões em tempo absoluto) e é recortado na janela do plano
      args.push('-loop', '1', '-framerate', String(fps), '-t', sec(b + 0.5), '-i', ov.titlePng);
      const fadeOutAt = Math.max(titleFrom, titleUntil - TITLE_FADE);
      filters.push(
        `[${n++}:v]scale=${W}:${H},format=rgba,fade=t=in:st=${sec(titleFrom)}:d=${TITLE_FADE}:alpha=1,fade=t=out:st=${sec(fadeOutAt)}:d=${TITLE_FADE}:alpha=1,trim=start_frame=${job.f0},setpts=PTS-STARTPTS[title]`,
        `[${cur}][title]overlay=0:0:format=auto:eof_action=pass[t${i}]`,
      );
      cur = `t${i}`;
    }
    for (const [k, png] of always.entries()) {
      args.push('-i', png);
      filters.push(`[${n++}:v]scale=${W}:${H},format=rgba[ov${k}]`, `[${cur}][ov${k}]overlay=0:0:format=auto[al${k}]`);
      cur = `al${k}`;
    }
    filters.push(`[${cur}]format=yuv420p[out]`);
    await runFfmpeg([
      ...args,
      '-filter_complex', filters.join(';'),
      '-map', '[out]', '-an', '-frames:v', String(frames), '-r', String(fps),
      '-c:v', 'libx264', ...enc, '-pix_fmt', 'yuv420p', '-g', String(fps * 2), '-video_track_timescale', String(fps * 512),
      files[i]!,
    ], { timeoutMs: 20 * 60 * 1000 });
  };

  try {
    const limit = Math.max(1, Math.min(4, Math.floor(cpus().length / 2)));
    await pool(jobs, limit, renderShot);
    const list = path.join(opts.workDir, 'planos.txt');
    await writeFile(list, files.map((f) => `file '${path.resolve(f).replace(/'/g, "'\\''")}'`).join('\n') + '\n');
    await runFfmpeg([
      '-f', 'concat', '-safe', '0', '-i', list, '-i', opts.master,
      '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
      '-af', `aresample=48000,apad,atrim=duration=${sec(totalFrames / fps)}`,
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', opts.output,
    ], { timeoutMs: 20 * 60 * 1000 });
    const p = await ffprobe(opts.output);
    return { durationSeconds: r3(p.durationSeconds), shots: jobs.length };
  } finally {
    await Promise.all([...files, path.join(opts.workDir, 'planos.txt')].map((f) => rm(f, { force: true })));
  }
}

/* ------------------------------------------------------------------ */
/* Cartões e letreiros (satori + resvg)                                */
/* ------------------------------------------------------------------ */

type Node = { type: string; props: Record<string, unknown> };
function h(type: string, style: Record<string, unknown>, ...children: unknown[]): Node {
  const kids = children.flat().filter((c) => c !== null && c !== undefined && c !== false && c !== '');
  return { type, props: { style, children: kids.length === 0 ? undefined : kids.length === 1 ? kids[0] : kids } };
}

async function treeToPng(tree: Node, output: string, width = PODCAST_VIDEO_SIZE.width, height = PODCAST_VIDEO_SIZE.height): Promise<string> {
  const svg = await satori(tree as never, { width, height, fonts: loadSlideFonts() });
  await writeFile(output, (await rasterizeSvg(svg)).png);
  return output;
}

/** cores dos cartões: azul-marinho (A), grafite quente (B), ardósia (aberto) */
const CARD_COLORS = { A: '#1B2A47', B: '#3B3431', W: '#25303B' } as const;

function cardTree(o: { color: string; title: string; label: string; imageDataUri?: string }): Node {
  const { width, height } = PODCAST_VIDEO_SIZE;
  return h('div', { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', width, height, background: o.color, fontFamily: 'Inter' },
    o.imageDataUri
      ? h('div', { display: 'flex', width: 420, height: 420, borderRadius: 210, overflow: 'hidden', marginBottom: 48, border: '6px solid rgba(255,255,255,0.18)' },
          { type: 'img', props: { src: o.imageDataUri, width: 420, height: 420, style: { width: 420, height: 420, objectFit: 'cover' } } })
      : null,
    h('div', { display: 'flex', fontSize: 84, fontWeight: 800, color: '#FFFFFF', letterSpacing: -1.5, maxWidth: 1600, textAlign: 'center' }, clampText(o.title, 48)),
    h('div', { display: 'flex', fontSize: 36, fontWeight: 600, color: 'rgba(255,255,255,0.72)', marginTop: 22, maxWidth: 1600 }, clampText(o.label, 70)),
  );
}

/** Clipe mudo de imagem parada (`seconds` s, 25 qps, 1920x1080, H.264 sem áudio). */
async function stillVideo(png: string, output: string, seconds: number): Promise<string> {
  const { width, height, fps } = PODCAST_VIDEO_SIZE;
  const d = sec(Math.max(1 / fps, seconds));
  await runFfmpeg([
    '-loop', '1', '-framerate', String(fps), '-t', d, '-i', png,
    '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p`,
    '-an', '-t', d, '-r', String(fps), '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output,
  ]);
  return output;
}

const IMAGE_MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };

/**
 * Tomada substituta (prévia de montagem, ensaio e modo de demonstração; nada é gerado em fornecedor): um cartão de cor
 * lisa com o nome do apresentador e a etiqueta (ex.: "Câmera A · prévia"), parado, sem som, com `seconds` de duração,
 * 25 qps. Com `imagePath` (retrato do apresentador), a imagem entra ao centro do cartão.
 */
export async function generatePodcastStandIn(opts: { output: string; seconds: number; name: string; label: string; side: 'A' | 'B'; imagePath?: string; workDir: string }): Promise<string> {
  await mkdir(opts.workDir, { recursive: true });
  let imageDataUri: string | undefined;
  if (opts.imagePath) {
    const mime = IMAGE_MIME[path.extname(opts.imagePath).toLowerCase()] ?? 'image/png';
    imageDataUri = `data:${mime};base64,${(await readFile(opts.imagePath)).toString('base64')}`;
  }
  const png = path.join(opts.workDir, `cartao-${opts.side}-${path.basename(opts.output).replace(/\.[a-z0-9]+$/i, '')}.png`);
  try {
    await treeToPng(cardTree({ color: CARD_COLORS[opts.side], title: opts.name, label: opts.label, imageDataUri }), png);
    return await stillVideo(png, opts.output, opts.seconds);
  } finally {
    await rm(png, { force: true });
  }
}

/** PNG 1920x1080 transparente com o letreiro da pergunta do episódio (terço inferior, até 2 linhas). */
export async function renderPodcastTitlePng(opts: { output: string; question: string; kicker?: string }): Promise<string> {
  const { width, height } = PODCAST_VIDEO_SIZE;
  const question = clampText(opts.question, 84);
  const kicker = opts.kicker ? clampText(opts.kicker, 40) : '';
  const size = question.length > 56 ? 50 : 58;
  return treeToPng(
    h('div', { display: 'flex', width, height, position: 'relative', fontFamily: 'Inter' },
      h('div', { display: 'flex', flexDirection: 'column', position: 'absolute', left: 96, bottom: 128, maxWidth: 1240, padding: '26px 38px 30px 34px', background: 'rgba(12,15,28,0.82)', borderRadius: 14, borderLeft: '8px solid #FF7A08' },
        kicker ? h('div', { display: 'flex', fontSize: 26, fontWeight: 700, color: '#FFB070', letterSpacing: 2, marginBottom: 10 }, kicker.toUpperCase()) : null,
        h('div', { display: 'flex', fontSize: size, fontWeight: 800, lineHeight: 1.12, color: '#FFFFFF', letterSpacing: -0.8 }, question),
      ),
    ),
    opts.output,
  );
}

/** PNG 1920x1080 transparente com o aviso discreto de canto (ex.: "Apresentadores gerados por IA"). */
export async function renderPodcastNoticePng(opts: { output: string; text: string }): Promise<string> {
  const { width, height } = PODCAST_VIDEO_SIZE;
  return treeToPng(
    h('div', { display: 'flex', width, height, position: 'relative', fontFamily: 'Inter' },
      h('div', { display: 'flex', position: 'absolute', left: 40, bottom: 36, padding: '7px 14px', background: 'rgba(0,0,0,0.45)', borderRadius: 8, fontSize: 22, fontWeight: 600, color: 'rgba(255,255,255,0.88)' }, clampText(opts.text, 60)),
    ),
    opts.output,
  );
}

/** Clipe mudo substituto do plano aberto (`bank` em modo de demonstração): cartão "Plano aberto · prévia". */
export async function generatePodcastWideStandIn(opts: { output: string; seconds: number; workDir: string }): Promise<string> {
  await mkdir(opts.workDir, { recursive: true });
  const png = path.join(opts.workDir, `cartao-aberto-${path.basename(opts.output).replace(/\.[a-z0-9]+$/i, '')}.png`);
  try {
    await treeToPng(cardTree({ color: CARD_COLORS.W, title: 'Plano aberto', label: 'Os dois na mesa · prévia' }), png);
    return await stillVideo(png, opts.output, opts.seconds);
  } finally {
    await rm(png, { force: true });
  }
}
