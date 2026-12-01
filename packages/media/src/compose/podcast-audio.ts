import { rm } from 'node:fs/promises';
import { ffprobe, runFfmpeg, sec } from './ffmpeg';
import { LOUDNESS_TARGET, loudnormSecondPass, measureLoudness } from './loudness';

/**
 * Áudio do podcast do curso: emenda as partes gravadas (uma por pedido ao Text to Dialogue), nivela o volume
 * (loudnorm em duas passadas, ganho linear, alvo −16 LUFS / −1,5 dBTP / LRA 11, o mesmo dos vídeos) e grava MP3.
 * Sem limpeza de voz: o diálogo do ElevenLabs já sai limpo, e o filtro de ruído poderia comer respiração e risada.
 */
export interface PodcastJoinResult {
  durationSeconds: number;
  inputI: number | null;
  outputI: number | null;
}

const num = (s: string | undefined) => {
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** Emenda `parts` (na ordem) em `output` (MP3 44,1 kHz, 128 kbps, mono), com o volume nivelado. */
export async function joinPodcastAudio(opts: { parts: string[]; output: string; target?: typeof LOUDNESS_TARGET }): Promise<PodcastJoinResult> {
  if (!opts.parts.length) throw new Error('nenhuma parte de áudio para emendar');
  const target = opts.target ?? LOUDNESS_TARGET;
  const joined = opts.output.replace(/(\.[a-z0-9]+)?$/i, '.joined.wav');
  try {
    const inputs = opts.parts.flatMap((p) => ['-i', p]);
    const norm = opts.parts.map((_, i) => `[${i}:a]aresample=44100,aformat=sample_fmts=s16:channel_layouts=mono[a${i}]`).join(';');
    const concat = `${opts.parts.map((_, i) => `[a${i}]`).join('')}concat=n=${opts.parts.length}:v=0:a=1[out]`;
    await runFfmpeg([...inputs, '-filter_complex', `${norm};${concat}`, '-map', '[out]', '-c:a', 'pcm_s16le', joined], { timeoutMs: 10 * 60 * 1000 });
    const m = await measureLoudness(joined, target);
    const inputI = num(m?.input_i);
    // silêncio (modo de demonstração) ou medida impossível: só converte
    const filter = m && inputI !== null && inputI > -70 ? `${loudnormSecondPass(m, target)},aresample=44100` : 'aresample=44100';
    await runFfmpeg(['-i', joined, '-af', filter, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', opts.output], { timeoutMs: 10 * 60 * 1000 });
    const after = filter.startsWith('loudnorm') ? await measureLoudness(opts.output, target) : null;
    const probe = await ffprobe(opts.output);
    return { durationSeconds: Math.round(probe.durationSeconds * 1000) / 1000, inputI, outputI: num(after?.input_i) ?? inputI };
  } finally {
    await rm(joined, { force: true });
  }
}

/** MP3 de silêncio com a duração pedida (modo de demonstração do podcast: nada é chamado). */
export async function generateSilenceMp3(output: string, seconds: number) {
  await runFfmpeg(['-f', 'lavfi', '-t', sec(Math.max(1, seconds)), '-i', 'anullsrc=r=44100:cl=mono', '-c:a', 'libmp3lame', '-b:a', '64k', output]);
  return output;
}
