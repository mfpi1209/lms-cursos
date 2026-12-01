import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ffmpegProber, pcmLevels } from './media-probe';

/**
 * O medidor de verdade (ffmpeg do sistema), com arquivos montados aqui: sem rede e sem fornecedor. Pulado onde não há
 * ffmpeg instalado.
 */
const hasFfmpeg = spawnSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-version']).status === 0 && spawnSync(process.env.FFPROBE_PATH || 'ffprobe', ['-version']).status === 0;

/** WAV PCM 16 bits mono com um tom de 220 Hz (amplitude 8000 de 32768 por padrão; 0 = silêncio) */
function wav(seconds: number, rate = 16000, amplitude = 8000): Uint8Array {
  const n = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 220 * i) / rate) * amplitude), 44 + i * 2);
  return new Uint8Array(b);
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
/** PNG cinza liso, válido, do tamanho pedido */
function png(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8 bits, tons de cinza
  const raw = Buffer.alloc((width + 1) * height, 0x80);
  for (let y = 0; y < height; y++) raw[y * (width + 1)] = 0;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

const leftovers = () => readdirSync(tmpdir()).filter((f) => f.startsWith('lms-probe-')).length;

describe('nível do PCM em blocos', () => {
  it('amostra partida entre dois blocos é juntada', () => {
    const pcm = Buffer.alloc(8);
    [1000, -16384, 32767, -32768].forEach((v, i) => pcm.writeInt16LE(v, i * 2));
    const whole = pcmLevels();
    whole.push(pcm);
    const split = pcmLevels();
    split.push(pcm.subarray(0, 3));
    split.push(pcm.subarray(3, 4));
    split.push(pcm.subarray(4, 4));
    split.push(pcm.subarray(4, 7));
    split.push(pcm.subarray(7));
    expect(split.result()).toEqual(whole.result());
    expect(whole.result().samples).toBe(4);
    expect(whole.result().peakDb).toBeCloseTo(0, 5);
  });

  it('sem amostras: null; só zeros: o piso de -120 dB', () => {
    expect(pcmLevels().result()).toMatchObject({ rmsDb: null, peakDb: null });
    const zeros = pcmLevels();
    zeros.push(Buffer.alloc(100));
    expect(zeros.result()).toMatchObject({ rmsDb: -120, peakDb: -120 });
  });
});

describe.skipIf(!hasFfmpeg)('medidor com ffmpeg', () => {
  it('mede a duração do áudio decodificando (12 s de WAV)', async () => {
    const before = leftovers();
    const p = await ffmpegProber.audio(wav(12), 'wav', 120);
    expect(p.hasAudio).toBe(true);
    expect(p.hasVideo).toBe(false);
    expect(p.seconds).toBeGreaterThan(11.9);
    expect(p.seconds).toBeLessThan(12.1);
    // o arquivo temporário (voz de uma pessoa) não fica para trás
    expect(leftovers()).toBe(before);
  });

  it('para de decodificar pouco depois do máximo (arquivo longo não é lido inteiro)', async () => {
    const p = await ffmpegProber.audio(wav(40, 8000), 'wav', 20);
    expect(p.seconds).toBeGreaterThan(20);
    expect(p.seconds).toBeLessThanOrEqual(25.1);
  });

  it('mede o volume: tom de amplitude conhecida dá RMS e pico perto do esperado', async () => {
    // seno de amplitude A: pico = A/32768 e RMS = A/(32768·√2); 16384 → pico ≈ -6,0 dBFS e RMS ≈ -9,0 dBFS
    const p = await ffmpegProber.audio(wav(3, 8000, 16384), 'wav', 120);
    expect(p.peakDb!).toBeGreaterThan(-6.5);
    expect(p.peakDb!).toBeLessThan(-5.5);
    expect(p.rmsDb!).toBeGreaterThan(-9.6);
    expect(p.rmsDb!).toBeLessThan(-8.4);
    // amplitude 8000 (o padrão): RMS ≈ -15,3 dBFS
    const q = await ffmpegProber.audio(wav(3, 16000), 'wav', 120);
    expect(q.rmsDb!).toBeGreaterThan(-16);
    expect(q.rmsDb!).toBeLessThan(-14.5);
  });

  it('silêncio dá RMS muito baixo', async () => {
    const p = await ffmpegProber.audio(wav(3, 8000, 0), 'wav', 120);
    expect(p.hasAudio).toBe(true);
    expect(p.rmsDb!).toBeLessThan(-90);
    expect(p.peakDb!).toBeLessThan(-90);
  });

  it('bytes que não são áudio: sem áudio, duração zero', async () => {
    const junk = new Uint8Array(4000).fill(7);
    junk.set(Buffer.from('RIFF\0\0\0\0WAVE'));
    const p = await ffmpegProber.audio(junk, 'wav', 120);
    expect(p.hasAudio && p.seconds > 0).toBe(false);
    expect((await ffmpegProber.audio(png(64, 64), 'webm', 120)).hasAudio).toBe(false);
  });

  it('lê as dimensões de uma imagem e devolve null para o que não abre', async () => {
    expect(await ffmpegProber.image(png(640, 800), 'png')).toEqual({ width: 640, height: 800 });
    const fake = new Uint8Array(200).fill(1);
    fake.set([0xff, 0xd8, 0xff, 0xe0]);
    expect(await ffmpegProber.image(fake, 'jpg')).toBeNull();
    expect(await ffmpegProber.image(wav(1), 'jpg')).toBeNull();
  });
});
