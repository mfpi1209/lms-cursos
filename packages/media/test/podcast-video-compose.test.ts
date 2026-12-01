import { existsSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  audioEnvelope,
  buildPodcastMaster,
  cutSpeakerAudio,
  ffprobe,
  ffprobeJson,
  generatePodcastStandIn,
  generatePodcastWideStandIn,
  generateTestClip,
  generateToneMp3,
  renderPodcastNoticePng,
  renderPodcastTitlePng,
  renderPodcastVideo,
  runFfmpeg,
  type RenderShot,
  type RenderTake,
} from '../src/compose';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'lms-podcast-video-'));

/** Quantidade de quadros de vídeo do arquivo (contados). */
async function frameCount(file: string): Promise<number> {
  const j = await ffprobeJson<{ streams: Array<{ nb_read_frames?: string }> }>(file, ['-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames']);
  return Number(j.streams[0]?.nb_read_frames ?? 0);
}

/** PSNR (dB) entre o quadro de `a` no instante `ta` e o de `b` em `tb` (b é ajustado a 1280x720 como na montagem). */
let psnrN = 0;
async function psnr(a: string, ta: number, b: string, tb: number): Promise<number> {
  const dir = path.dirname(a);
  const fa = path.join(dir, `psnr-${psnrN}-a.png`);
  const fb = path.join(dir, `psnr-${psnrN++}-b.png`);
  await runFfmpeg(['-ss', ta.toFixed(3), '-i', a, '-frames:v', '1', fa]);
  await runFfmpeg(['-ss', tb.toFixed(3), '-i', b, '-frames:v', '1', '-vf', 'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,setsar=1', fb]);
  const { stderr } = await runFfmpeg(['-i', fa, '-i', fb, '-filter_complex', '[0:v]format=yuv420p[o];[1:v]format=yuv420p[r];[o][r]psnr', '-f', 'null', '-'], { loglevel: 'info' });
  const m = /average:([0-9.]+|inf)/.exec(stderr);
  if (!m) throw new Error(`psnr sem medida: ${stderr.slice(-300)}`);
  return m[1] === 'inf' ? 99 : Number(m[1]);
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

describe('podcast em vídeo: áudio-mestre e áudio das tomadas (ffmpeg real)', () => {
  it('mestre: silêncio de entrada e de saída, partes na ordem, offsets e duração exatos', async () => {
    const dir = tmp();
    const p1 = await generateToneMp3(path.join(dir, 'p1.mp3'), 2);
    const p2 = await generateToneMp3(path.join(dir, 'p2.mp3'), 1.5);
    const r = await buildPodcastMaster({ parts: [p1, p2], outputWav: path.join(dir, 'm.wav'), outputMp3: path.join(dir, 'm.mp3'), leadInSeconds: 1.2, tailOutSeconds: 1 });
    expect(r.partOffsets[0]).toBe(1.2);
    expect(r.partDurations[0]).toBeCloseTo(2, 1);
    expect(r.partDurations[1]).toBeCloseTo(1.5, 1);
    expect(r.partOffsets[1]).toBeCloseTo(1.2 + r.partDurations[0]!, 6);
    expect(r.durationSeconds).toBeCloseTo(1.2 + r.partDurations[0]! + r.partDurations[1]! + 1, 6);
    // o WAV tem exatamente a duração calculada (44,1 kHz mono)
    const wav = await ffprobe(path.join(dir, 'm.wav'));
    expect(wav.audioDurationSeconds ?? wav.durationSeconds).toBeCloseTo(r.durationSeconds, 3);
    expect(statSync(path.join(dir, 'm.wav')).size).toBeGreaterThanOrEqual(Math.round(r.durationSeconds * 44100) * 2);
    expect(existsSync(path.join(dir, 'm.mp3'))).toBe(true);
    // nivelado perto do alvo
    expect(r.outputI).not.toBeNull();
    expect(Math.abs(r.outputI! + 16)).toBeLessThan(2);
    // silêncio na entrada, som nas partes, silêncio na saída
    const env = (a: number, b: number) => audioEnvelope(path.join(dir, 'm.wav'), a, b);
    expect(Math.max(...(await env(0.05, 1.1)))).toBeLessThan(-60);
    expect(mean(await env(1.4, 3.0))).toBeGreaterThan(-35);
    expect(mean(await env(r.partOffsets[1]! + 0.2, r.partOffsets[1]! + 1.3))).toBeGreaterThan(-35);
    expect(Math.max(...(await env(r.durationSeconds - 0.9, r.durationSeconds - 0.05)))).toBeLessThan(-60);
  });

  it('áudio da tomada: só as janelas mantidas têm som, o resto é silêncio, e a duração é a da janela', async () => {
    const dir = tmp();
    const master = path.join(dir, 'tone.wav');
    await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=300:sample_rate=44100:duration=6', '-af', 'volume=0.5', '-ac', '1', '-c:a', 'pcm_s16le', master]);
    const out = path.join(dir, 'take.mp3');
    // janela [1, 7]: passa do fim do mestre (6 s) e é completada com silêncio
    const r = await cutSpeakerAudio({ master, output: out, from: 1, to: 7, keep: [[2, 3], [4.5, 5]] });
    expect(r.durationSeconds).toBe(6);
    expect((await ffprobe(out)).durationSeconds).toBeCloseTo(6, 1);
    const env = (a: number, b: number) => audioEnvelope(out, a, b);
    // tempo da tomada = tempo do episódio - 1
    expect(mean(await env(1.1, 1.9))).toBeGreaterThan(-40); // [2, 3] do episódio
    expect(mean(await env(3.6, 3.9))).toBeGreaterThan(-40); // [4,5, 5]
    expect(Math.max(...(await env(0.05, 0.9)))).toBeLessThan(-50);
    expect(Math.max(...(await env(2.1, 3.4)))).toBeLessThan(-50);
    expect(Math.max(...(await env(4.2, 5.9)))).toBeLessThan(-50); // depois do fim do mestre
  });
});

describe('podcast em vídeo: montagem (ffmpeg real, qualidade rápida)', () => {
  const D = 8;
  const shots: RenderShot[] = [
    { camera: 'W', start: 0, end: 1.6 },
    { camera: 'A', start: 1.6, end: 3.52 },
    { camera: 'B', start: 3.52, end: 5.2 },
    { camera: 'A', start: 5.2, end: 6.4 },
    { camera: 'W', start: 6.4, end: D },
  ];

  async function fixtures() {
    const dir = tmp();
    const master = path.join(dir, 'master.wav');
    await runFfmpeg(['-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=44100:duration=${D}`, '-ac', '1', '-c:a', 'pcm_s16le', master]);
    // tomadas de tamanhos e qps diferentes (o editor normaliza)
    const a = await generateTestClip({ output: path.join(dir, 'a.mp4'), seconds: D, width: 640, height: 360, fps: 30 });
    const b = await generateTestClip({ output: path.join(dir, 'b.mp4'), seconds: D, width: 480, height: 360, fps: 25 });
    // B cobre [0,5, 8,5]: o aberto do começo congela o primeiro quadro dele
    const takes: RenderTake[] = [{ presenter: 'A', from: 0, to: D, file: a }, { presenter: 'B', from: 0.5, to: D + 0.5, file: b }];
    return { dir, master, takes };
  }

  it('tela dividida e clipe da dupla: duração certa (±1 quadro), vídeo e áudio, 1280x720, com letreiros', async () => {
    const { dir, master, takes } = await fixtures();
    const title = await renderPodcastTitlePng({ output: path.join(dir, 'title.png'), question: 'Vale a pena aprender a programar hoje?', kicker: 'Pergunta do público' });
    const notice = await renderPodcastNoticePng({ output: path.join(dir, 'notice.png'), text: 'Apresentadores gerados por IA' });
    const split = await renderPodcastVideo({
      master, duration: D, shots, takes, wide: { source: 'split', focusX: { A: 0.4, B: 0.6 } },
      overlays: { titlePng: title, titleFrom: 0.5, titleUntil: 3, alwaysPngs: [notice] },
      output: path.join(dir, 'split.mp4'), workDir: path.join(dir, 'work-split'), quality: 'fast',
    });
    expect(split.shots).toBe(5);
    const p = await ffprobe(path.join(dir, 'split.mp4'));
    expect(p.hasVideo && p.hasAudio).toBe(true);
    expect([p.width, p.height]).toEqual([1280, 720]);
    expect(Math.abs((p.videoDurationSeconds ?? 0) - D)).toBeLessThanOrEqual(0.04 + 1e-6);
    expect(await frameCount(path.join(dir, 'split.mp4'))).toBe(D * 25);
    expect(Math.abs((p.audioDurationSeconds ?? 0) - D)).toBeLessThan(0.1);
    // cada plano mostra o instante certo da tomada: B começa 0,5 s depois do episódio (t do episódio = t - 0,5 no arquivo)
    const out = path.join(dir, 'split.mp4');
    const right = await psnr(out, 4, takes[1]!.file, 3.5);
    // A (30 qps, sem deslocamento) no plano de 5,2 a 6,4 s
    const rightA = await psnr(out, 5.8, takes[0]!.file, 5.8);
    expect(rightA).toBeGreaterThan(await psnr(out, 5.8, takes[0]!.file, 5.6) + 3);
    expect(right).toBeGreaterThan(await psnr(out, 4, takes[1]!.file, 4) + 3);
    expect(right).toBeGreaterThan(await psnr(out, 4, takes[1]!.file, 3.3) + 3);

    const wideClip = await generatePodcastWideStandIn({ output: path.join(dir, 'wide.mp4'), seconds: 1.2, workDir: dir });
    const bank = await renderPodcastVideo({
      master, duration: D, shots, takes, wide: { source: 'bank', clips: [wideClip, takes[0]!.file] },
      output: path.join(dir, 'bank.mp4'), workDir: path.join(dir, 'work-bank'), quality: 'fast',
    });
    expect(bank.shots).toBe(5);
    const q = await ffprobe(path.join(dir, 'bank.mp4'));
    expect(q.hasVideo && q.hasAudio).toBe(true);
    expect([q.width, q.height]).toEqual([1280, 720]);
    expect(await frameCount(path.join(dir, 'bank.mp4'))).toBe(D * 25);
  }, 120_000);

  it('cobertura parcial congela o quadro em vez de falhar; apresentador sem tomada é erro claro', async () => {
    const { dir, master, takes } = await fixtures();
    // A só tem imagem de 2 a 4 s; o plano A de 5,2 a 6,4 fica com o último quadro congelado
    const shortA = await generateTestClip({ output: path.join(dir, 'a-curta.mp4'), seconds: 2, width: 640, height: 360 });
    const partial = [{ presenter: 'A' as const, from: 2, to: 4, file: shortA }, takes[1]!];
    const r = await renderPodcastVideo({
      master, duration: D, shots: shots.map((s) => (s.camera === 'W' ? { ...s, camera: 'B' as const } : s)),
      takes: partial, wide: { source: 'none' }, output: path.join(dir, 'parcial.mp4'), workDir: path.join(dir, 'work-p'), quality: 'fast',
    });
    expect(r.shots).toBe(5);
    expect(await frameCount(path.join(dir, 'parcial.mp4'))).toBe(D * 25);

    await expect(renderPodcastVideo({
      master, duration: D, shots, takes: [takes[1]!], wide: { source: 'split' }, output: path.join(dir, 'x.mp4'), workDir: path.join(dir, 'work-x'), quality: 'fast',
    })).rejects.toThrow(/nenhuma tomada do apresentador A/);
    await expect(renderPodcastVideo({
      master, duration: D, shots, takes, wide: { source: 'none' }, output: path.join(dir, 'y.mp4'), workDir: path.join(dir, 'work-y'), quality: 'fast',
    })).rejects.toThrow(/sem plano aberto/);
    await expect(renderPodcastVideo({
      master, duration: D, shots, takes, wide: { source: 'bank', clips: [] }, output: path.join(dir, 'z.mp4'), workDir: path.join(dir, 'work-z'), quality: 'fast',
    })).rejects.toThrow(/nenhum clipe/);
  }, 120_000);

  it('tomada substituta: cartão parado, sem som, 1920x1080, com a duração pedida', async () => {
    const dir = tmp();
    const portrait = await renderPodcastNoticePng({ output: path.join(dir, 'retrato.png'), text: 'retrato' });
    const out = await generatePodcastStandIn({ output: path.join(dir, 'standin.mp4'), seconds: 2, name: 'Nanda', label: 'Câmera A · prévia', side: 'A', imagePath: portrait, workDir: dir });
    const p = await ffprobe(out);
    expect(p.hasVideo).toBe(true);
    expect(p.hasAudio).toBe(false);
    expect([p.width, p.height]).toEqual([1920, 1080]);
    expect(p.durationSeconds).toBeCloseTo(2, 1);
    const t = await ffprobe(await renderPodcastTitlePng({ output: path.join(dir, 't.png'), question: 'x'.repeat(200) }));
    expect([t.width, t.height]).toEqual([1920, 1080]);
  }, 60_000);
});
