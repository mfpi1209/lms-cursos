import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Conferência de arquivos enviados com o ffmpeg do sistema (o mesmo das miniaturas; `FFMPEG_PATH`/`FFPROBE_PATH`
 * sobrescrevem). Sem custo e sem fornecedor. Não usa `@lms/media/compose` para a web não carregar o pipeline de vídeo.
 */

export interface ImageProbe {
  width: number;
  height: number;
}
export interface AudioProbe {
  hasAudio: boolean;
  /** faixa de vídeo de verdade (capa embutida de MP3/M4A não conta) */
  hasVideo: boolean;
  /** duração do áudio DECODIFICADO (não confia no cabeçalho; gravações do navegador vêm sem duração) */
  seconds: number;
  /** volume médio (RMS) em dBFS, medido no áudio decodificado; null quando não há áudio. Silêncio total = -120 */
  rmsDb: number | null;
  /** pico em dBFS (0 = no limite, perto disso estoura); null quando não há áudio. Silêncio total = -120 */
  peakDb: number | null;
}
export interface MediaProber {
  /** dimensões da imagem, ou null se o arquivo não abre como imagem */
  image(bytes: Uint8Array, ext: string): Promise<ImageProbe | null>;
  /** `maxSeconds`: para de decodificar pouco depois disso (arquivo pequeno pode ter horas de áudio) */
  audio(bytes: Uint8Array, ext: string, maxSeconds: number): Promise<AudioProbe>;
}

export class ProbeUnavailableError extends Error {
  constructor(bin: string, cause: string) {
    super(`${bin} não pôde ser executado (${cause}); instale o ffmpeg ou defina FFMPEG_PATH/FFPROBE_PATH`);
    this.name = 'ProbeUnavailableError';
  }
}

/**
 * `onStdout`: recebe cada bloco da saída (e então `stdout` volta vazio); serve para medir áudio decodificado sem
 * guardar tudo em memória.
 */
function run(bin: string, args: string[], opts: { onStdout?: (chunk: Buffer) => void; timeoutMs?: number } = {}): Promise<{ code: number | null; stdout: string; stdoutBytes: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    let stdoutBytes = 0;
    child.stdout.on('data', (d: Buffer) => {
      stdoutBytes += d.length;
      if (opts.onStdout) opts.onStdout(d);
      else if (stdout.length < 1_000_000) stdout += d.toString('utf8');
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 60_000);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(new ProbeUnavailableError(bin, e.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stdoutBytes });
    });
  });
}

async function withTempFile<T>(bytes: Uint8Array, ext: string, fn: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'lms-probe-'));
  try {
    const file = path.join(dir, `in.${ext.replace(/[^a-z0-9]/gi, '') || 'bin'}`);
    await writeFile(file, bytes);
    return await fn(file);
  } finally {
    // o arquivo temporário pode ser foto ou voz de uma pessoa: nunca fica para trás
    await rm(dir, { recursive: true, force: true });
  }
}

interface Streams {
  streams?: Array<{ codec_type?: string; width?: number; height?: number; disposition?: { attached_pic?: number } }>;
}

async function streamsOf(file: string): Promise<NonNullable<Streams['streams']>> {
  const r = await run(process.env.FFPROBE_PATH || 'ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:stream_disposition=attached_pic', '-of', 'json', file]);
  if (r.code !== 0) return [];
  try {
    return (JSON.parse(r.stdout) as Streams).streams ?? [];
  } catch {
    return [];
  }
}

/** taxa usada só para MEDIR a duração e o volume (PCM 16 bits mono): 2 bytes por amostra */
const MEASURE_RATE = 8000;
/** piso dos dB: silêncio total (log de zero = -Infinity) vira este número */
const SILENCE_DB = -120;

const toDb = (ratio: number) => (ratio > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(ratio)) : SILENCE_DB);

/**
 * Soma dos quadrados e pico de PCM s16le recebido em blocos. Um bloco pode terminar no meio de uma amostra (1 byte):
 * esse byte fica guardado e é juntado ao começo do próximo bloco.
 */
export function pcmLevels() {
  let sumSquares = 0;
  let peak = 0;
  let samples = 0;
  let carry: number | null = null;
  const add = (v: number) => {
    sumSquares += v * v;
    const a = Math.abs(v);
    if (a > peak) peak = a;
    samples++;
  };
  return {
    push(chunk: Buffer) {
      let i = 0;
      if (carry !== null && chunk.length) {
        const lo = carry;
        const hi = chunk[0]!;
        add(((hi << 8) | lo) << 16 >> 16);
        carry = null;
        i = 1;
      }
      for (; i + 1 < chunk.length; i += 2) add(chunk.readInt16LE(i));
      if (i < chunk.length) carry = chunk[i]!;
    },
    result(): { rmsDb: number | null; peakDb: number | null; samples: number } {
      if (!samples) return { rmsDb: null, peakDb: null, samples };
      return { rmsDb: toDb(Math.sqrt(sumSquares / samples) / 32768), peakDb: toDb(peak / 32768), samples };
    },
  };
}

export const ffmpegProber: MediaProber = {
  async image(bytes, ext) {
    return withTempFile(bytes, ext, async (file) => {
      const v = (await streamsOf(file)).find((s) => s.codec_type === 'video');
      return v?.width && v.height ? { width: v.width, height: v.height } : null;
    });
  },
  async audio(bytes, ext, maxSeconds) {
    return withTempFile(bytes, ext, async (file) => {
      const streams = await streamsOf(file);
      const hasAudio = streams.some((s) => s.codec_type === 'audio');
      const hasVideo = streams.some((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
      if (!hasAudio) return { hasAudio, hasVideo, seconds: 0, rmsDb: null, peakDb: null };
      // decodifica a primeira faixa de áudio, conta as amostras e mede o volume; `-t` limita o trabalho
      const levels = pcmLevels();
      const r = await run(
        process.env.FFMPEG_PATH || 'ffmpeg',
        ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-t', String(Math.ceil(maxSeconds) + 5), '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(MEASURE_RATE), '-f', 's16le', 'pipe:1'],
        { onStdout: (d) => levels.push(d), timeoutMs: 120_000 },
      );
      if (r.code !== 0 && r.stdoutBytes === 0) return { hasAudio: false, hasVideo, seconds: 0, rmsDb: null, peakDb: null };
      const { rmsDb, peakDb } = levels.result();
      return { hasAudio, hasVideo, seconds: r.stdoutBytes / (MEASURE_RATE * 2), rmsDb, peakDb };
    });
  },
};

/**
 * Conversões para o envio a fornecedor na geração aprovada do apresentador real: o HeyGen recebe PNG ou JPEG (a
 * captura aceita WebP) e o ElevenLabs recebe MP3 (a gravação do navegador é WebM/Opus ou MP4). Tudo local, com o
 * ffmpeg; o arquivo temporário é sempre apagado.
 */
export interface MediaConverter {
  toJpeg(bytes: Uint8Array, ext: string): Promise<Uint8Array>;
  toMp3(bytes: Uint8Array, ext: string): Promise<Uint8Array>;
}

async function convert(bytes: Uint8Array, ext: string, outName: string, args: string[]): Promise<Uint8Array> {
  return withTempFile(bytes, ext, async (file) => {
    const out = path.join(path.dirname(file), outName);
    const r = await run(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-nostdin', '-v', 'error', '-y', '-i', file, ...args, out], { timeoutMs: 120_000 });
    const data = r.code === 0 ? await readFile(out).catch(() => null) : null;
    if (!data?.byteLength) throw new Error('O servidor não conseguiu converter o arquivo (ffmpeg).');
    return new Uint8Array(data);
  });
}

export const ffmpegConverter: MediaConverter = {
  // -map_metadata -1: sai sem os metadados do arquivo original
  toJpeg: (bytes, ext) => convert(bytes, ext, 'out.jpg', ['-frames:v', '1', '-map_metadata', '-1', '-q:v', '2']),
  toMp3: (bytes, ext) => convert(bytes, ext, 'out.mp3', ['-map', '0:a:0', '-vn', '-map_metadata', '-1', '-ac', '1', '-ar', '44100', '-b:a', '192k']),
};
