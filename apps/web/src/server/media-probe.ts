import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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

function run(bin: string, args: string[], opts: { countStdout?: boolean; timeoutMs?: number } = {}): Promise<{ code: number | null; stdout: string; stdoutBytes: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    let stdoutBytes = 0;
    child.stdout.on('data', (d: Buffer) => {
      stdoutBytes += d.length;
      if (!opts.countStdout && stdout.length < 1_000_000) stdout += d.toString('utf8');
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

/** taxa usada só para MEDIR a duração (PCM 16 bits mono): 2 bytes por amostra */
const MEASURE_RATE = 8000;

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
      if (!hasAudio) return { hasAudio, hasVideo, seconds: 0 };
      // decodifica a primeira faixa de áudio e conta as amostras; `-t` limita o trabalho
      const r = await run(
        process.env.FFMPEG_PATH || 'ffmpeg',
        ['-hide_banner', '-nostdin', '-v', 'error', '-i', file, '-t', String(Math.ceil(maxSeconds) + 5), '-map', '0:a:0', '-vn', '-ac', '1', '-ar', String(MEASURE_RATE), '-f', 's16le', 'pipe:1'],
        { countStdout: true, timeoutMs: 120_000 },
      );
      if (r.code !== 0 && r.stdoutBytes === 0) return { hasAudio: false, hasVideo, seconds: 0 };
      return { hasAudio, hasVideo, seconds: r.stdoutBytes / (MEASURE_RATE * 2) };
    });
  },
};
