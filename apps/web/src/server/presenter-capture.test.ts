import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainError } from '@lms/db';
import type { StorageAdapter } from '@lms/media';
import { PRESENTER_CONSENT_TERM } from '@/lib/legal/presenter-consent';
import { ProbeUnavailableError, type MediaProber } from './media-probe';

/**
 * Validações de servidor da captura de apresentador real: aceite antes de tudo, tipo pelos bytes, tamanho, lado mínimo
 * da foto, duração medida da voz, e a ordem de gravação e de exclusão. Banco simulado (o repositório tem os próprios
 * testes com Postgres em `packages/db/test/presenter-captures.test.ts`); storage em memória; ffmpeg trocado por um
 * medidor de mentira (o de verdade é testado em `media-probe.test.ts`).
 */

const repo = vi.hoisted(() => ({
  createCapture: vi.fn(),
  captureFiles: vi.fn(),
  deleteCapture: vi.fn(),
  newCaptureId: () => 'pcap_teste0000000001',
}));
vi.mock('@lms/db', async () => {
  const actual = await vi.importActual<typeof import('@lms/db')>('@lms/db');
  return { ...actual, presenterCaptures: { ...actual.presenterCaptures, ...repo } };
});

const { CAPTURE_PHOTO_MAX_BYTES, CAPTURE_VOICE_MAX_BYTES, captureDto, checkCapturePhoto, checkCaptureVoice, readCaptureForm, removeCapture, saveCapture } = await import('./presenter-capture');

const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const WEBM = [0x1a, 0x45, 0xdf, 0xa3];
const MP4 = [0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70];
const WAV = [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WAVE')];
const PDF = [...Buffer.from('%PDF-1.7')];
/** arquivo com o cabeçalho dado; `seed` só deixa o conteúdo (e o sha256) diferente */
const file = (head: number[], seed = 0, size = 64) => {
  const b = new Uint8Array(size);
  b.set(head);
  b[size - 1] = seed;
  return b;
};

let image: { width: number; height: number } | null;
let audio: { hasAudio: boolean; hasVideo: boolean; seconds: number };
const calls = { image: 0, audio: 0 };
const prober: MediaProber = {
  image: async () => (calls.image++, image),
  audio: async () => (calls.audio++, audio),
};

let stored: Map<string, Uint8Array>;
const order: string[] = [];
const storage = {
  provider: 'memoria',
  putObject: async (key: string, body: Uint8Array) => {
    stored.set(key, body);
    order.push(`put:${key}`);
    return { key };
  },
  deleteObject: async (key: string) => {
    stored.delete(key);
    order.push(`del:${key}`);
  },
} as unknown as StorageAdapter;
const deps = { db: {} as never, storage, prober };
const actor = { workspaceId: 'wsp_1', userId: 'usr_autor' };

const POSES = ['front', 'three_quarter', 'profile_left', 'profile_right', 'up', 'extra'];
const upload = (over: Record<string, unknown> = {}, photos = 5) => ({
  name: 'Nanda',
  consentName: 'Fernanda Souza Lima',
  consentMode: 'self',
  consentAccepted: true,
  termVersion: PRESENTER_CONSENT_TERM.version,
  photos: POSES.slice(0, photos).map((pose, i) => ({ bytes: file(JPEG, i + 1), pose, originalName: `IMG_${i}.jpg` })),
  voice: { bytes: file(WEBM, 9), originalName: 'voz-gravada.webm' },
  ...over,
});

const fails = async (p: Promise<unknown>, code: string, re: RegExp) => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, 'deveria ter sido recusado').toBeInstanceOf(DomainError);
  expect((err as DomainError).code).toBe(code);
  expect((err as DomainError).message).toMatch(re);
};

beforeEach(() => {
  image = { width: 1200, height: 1600 };
  audio = { hasAudio: true, hasVideo: false, seconds: 42.04 };
  calls.image = calls.audio = 0;
  stored = new Map();
  order.length = 0;
  for (const f of Object.values(repo)) if ('mockReset' in f) f.mockReset();
  repo.createCapture.mockImplementation(async (_db, input) => (order.push('db:create'), { id: input.id, ...input }));
  repo.deleteCapture.mockImplementation(async () => (order.push('db:delete'), { deletedAssets: 6 }));
});

describe('foto', () => {
  it('aceita JPEG, PNG e WebP pelos bytes e devolve as dimensões', async () => {
    expect(await checkCapturePhoto(file(JPEG), prober)).toEqual({ mime: 'image/jpeg', ext: 'jpg', width: 1200, height: 1600 });
    expect((await checkCapturePhoto(file(PNG), prober)).mime).toBe('image/png');
    expect((await checkCapturePhoto(file([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')]), prober)).ext).toBe('webp');
  });

  it('recusa o que não é imagem, qualquer que seja o nome (PDF, áudio, vídeo, HTML, vazio)', async () => {
    for (const head of [PDF, WAV, MP4, WEBM, [...Buffer.from('<html><script>')], [...Buffer.from('GIF89a')]]) await fails(checkCapturePhoto(file(head), prober, 'A foto 2'), 'VALIDATION', /A foto 2 não é JPEG, PNG nem WebP/);
    await fails(checkCapturePhoto(new Uint8Array(0), prober), 'VALIDATION', /vazia/);
    expect(calls.image).toBe(0);
  });

  it('recusa acima de 5 MB (limite da imagem de referência do HeyGen) sem abrir o arquivo', async () => {
    expect(CAPTURE_PHOTO_MAX_BYTES).toBe(5 * 1024 * 1024);
    expect((await checkCapturePhoto(file(JPEG, 0, CAPTURE_PHOTO_MAX_BYTES), prober)).mime).toBe('image/jpeg');
    calls.image = 0;
    await fails(checkCapturePhoto(file(JPEG, 0, CAPTURE_PHOTO_MAX_BYTES + 1), prober), 'VALIDATION', /passa de 5 MB/);
    expect(calls.image).toBe(0);
  });

  it('recusa cabeçalho de imagem que não abre, e foto pequena demais', async () => {
    image = null;
    await fails(checkCapturePhoto(file(JPEG), prober), 'VALIDATION', /não abre como imagem/);
    image = { width: 479, height: 2000 };
    await fails(checkCapturePhoto(file(JPEG), prober), 'VALIDATION', /pequena demais \(479×2000\)/);
    image = { width: 480, height: 480 };
    expect((await checkCapturePhoto(file(JPEG), prober)).width).toBe(480);
  });

  it('sem ffmpeg no servidor, recusa em vez de aceitar sem conferir', async () => {
    const broken: MediaProber = { ...prober, image: async () => { throw new ProbeUnavailableError('ffprobe', 'ENOENT'); } };
    await fails(checkCapturePhoto(file(JPEG), broken), 'CONFLICT', /ffmpeg indisponível/);
  });
});

describe('voz', () => {
  it('aceita MP3, WAV, OGG e a gravação do navegador (WebM e M4A só de áudio), com a duração medida', async () => {
    expect(await checkCaptureVoice(file(WEBM), prober)).toEqual({ mime: 'audio/webm', ext: 'webm', durationSeconds: 42 });
    expect(await checkCaptureVoice(file(MP4), prober)).toMatchObject({ mime: 'audio/mp4', ext: 'm4a' });
    expect((await checkCaptureVoice(file(WAV), prober)).mime).toBe('audio/wav');
    expect((await checkCaptureVoice(file([...Buffer.from('ID3')]), prober)).mime).toBe('audio/mpeg');
    expect((await checkCaptureVoice(file([...Buffer.from('OggS')]), prober)).mime).toBe('audio/ogg');
  });

  it('recusa formato que não é áudio, arquivo vazio e acima de 10 MB', async () => {
    for (const head of [PDF, JPEG, PNG, [...Buffer.from('<html>')]]) await fails(checkCaptureVoice(file(head), prober), 'VALIDATION', /Formato de áudio não aceito/);
    await fails(checkCaptureVoice(new Uint8Array(0), prober), 'VALIDATION', /vazia/);
    await fails(checkCaptureVoice(file(WAV, 0, CAPTURE_VOICE_MAX_BYTES + 1), prober), 'VALIDATION', /passa de 10 MB/);
    expect(calls.audio).toBe(0);
  });

  it('duração: de 10 s a 2 min, medida no servidor', async () => {
    audio.seconds = 9.94;
    await fails(checkCaptureVoice(file(WAV), prober), 'VALIDATION', /tem 9 s\. Precisa de ao menos 10 s/);
    audio.seconds = 10;
    expect((await checkCaptureVoice(file(WAV), prober)).durationSeconds).toBe(10);
    audio.seconds = 120;
    expect((await checkCaptureVoice(file(WAV), prober)).durationSeconds).toBe(120);
    audio.seconds = 120.3;
    await fails(checkCaptureVoice(file(WAV), prober), 'VALIDATION', /passa de 2 minutos/);
  });

  it('recusa vídeo (WebM/MP4 com faixa de vídeo) e arquivo sem áudio legível', async () => {
    audio = { hasAudio: true, hasVideo: true, seconds: 30 };
    await fails(checkCaptureVoice(file(MP4), prober), 'VALIDATION', /é um vídeo/);
    audio = { hasAudio: false, hasVideo: false, seconds: 0 };
    await fails(checkCaptureVoice(file(WEBM), prober), 'VALIDATION', /Não foi possível ler o áudio/);
  });
});

describe('salvar a captura', () => {
  it('sem o aceite: recusa antes de abrir qualquer arquivo; nada vai para o storage nem para o banco', async () => {
    for (const consentAccepted of [false, undefined, 'true', 1]) await fails(saveCapture(deps, actor, upload({ consentAccepted }) as never), 'VALIDATION', /Sem a autorização/);
    expect(calls).toEqual({ image: 0, audio: 0 });
    expect(stored.size).toBe(0);
    expect(repo.createCapture).not.toHaveBeenCalled();
  });

  it('aceite sobre outra versão do termo é recusado (o texto mudou)', async () => {
    await fails(saveCapture(deps, actor, upload({ termVersion: '2025-01-01' }) as never), 'CONFLICT', /termo de autorização mudou/);
    await fails(saveCapture(deps, actor, upload({ termVersion: '' }) as never), 'CONFLICT', /termo/);
    expect(stored.size).toBe(0);
  });

  it('exige nome do apresentador, nome completo de quem autoriza e quem está registrando', async () => {
    await fails(saveCapture(deps, actor, upload({ name: ' ' }) as never), 'VALIDATION', /nome do apresentador/);
    await fails(saveCapture(deps, actor, upload({ consentName: 'Ana' }) as never), 'VALIDATION', /nome completo/);
    await fails(saveCapture(deps, actor, upload({ consentMode: '' }) as never), 'VALIDATION', /própria pessoa/);
    expect(stored.size).toBe(0);
  });

  it('de 3 a 6 fotos, poses conhecidas e sem repetir, fotos diferentes entre si', async () => {
    await fails(saveCapture(deps, actor, upload({}, 2) as never), 'VALIDATION', /de 3 a 6 fotos \(chegaram 2\)/);
    const seven = upload({}, 6);
    seven.photos.push({ bytes: file(JPEG, 77), pose: 'extra', originalName: 'x.jpg' });
    await fails(saveCapture(deps, actor, seven as never), 'VALIDATION', /chegaram 7/);
    const badPose = upload({}, 3);
    badPose.photos[1]!.pose = 'de-costas';
    await fails(saveCapture(deps, actor, badPose as never), 'VALIDATION', /Pose de foto desconhecida/);
    const dupPose = upload({}, 3);
    dupPose.photos[2]!.pose = 'front';
    await fails(saveCapture(deps, actor, dupPose as never), 'VALIDATION', /uma vez só/);
    const same = upload({}, 4);
    same.photos[3]!.bytes = same.photos[0]!.bytes;
    await fails(saveCapture(deps, actor, same as never), 'VALIDATION', /A foto 4 é igual à foto 1/);
    expect(stored.size).toBe(0);
    expect(repo.createCapture).not.toHaveBeenCalled();
  });

  it('uma foto inválida no meio, ou a voz faltando ou curta, recusa tudo e não guarda nada', async () => {
    const bad = upload();
    bad.photos[2]!.bytes = file(PDF, 3);
    await fails(saveCapture(deps, actor, bad as never), 'VALIDATION', /A foto 3 não é JPEG/);
    await fails(saveCapture(deps, actor, upload({ voice: null }) as never), 'VALIDATION', /Falta a amostra de voz/);
    audio.seconds = 4;
    await fails(saveCapture(deps, actor, upload() as never), 'VALIDATION', /ao menos 10 s/);
    expect(stored.size).toBe(0);
    expect(repo.createCapture).not.toHaveBeenCalled();
  });

  it('tudo certo: arquivos na pasta própria da captura e depois o registro com a autorização', async () => {
    await saveCapture(deps, actor, upload() as never);
    const prefix = 'wsp_1/presenter-captures/pcap_teste0000000001/';
    expect([...stored.keys()]).toEqual([`${prefix}foto-1-front.jpg`, `${prefix}foto-2-three_quarter.jpg`, `${prefix}foto-3-profile_left.jpg`, `${prefix}foto-4-profile_right.jpg`, `${prefix}foto-5-up.jpg`, `${prefix}voz.webm`]);
    expect(order.at(-1)).toBe('db:create');
    const input = repo.createCapture.mock.calls[0]![1];
    expect(input).toMatchObject({ id: 'pcap_teste0000000001', workspaceId: 'wsp_1', registeredBy: 'usr_autor', name: 'Nanda' });
    expect(input.consent).toMatchObject({ accepted: true, name: 'Fernanda Souza Lima', mode: 'self', termVersion: PRESENTER_CONSENT_TERM.version });
    expect(input.consent.termSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(input.voice).toMatchObject({ mimeType: 'audio/webm', durationSeconds: 42, storageProvider: 'memoria' });
    expect(input.photos.map((p: { pose: string }) => p.pose)).toEqual(POSES.slice(0, 5));
  });

  it('se o banco falhar, os arquivos já enviados são apagados do storage', async () => {
    repo.createCapture.mockRejectedValueOnce(new Error('banco fora'));
    await expect(saveCapture(deps, actor, upload() as never)).rejects.toThrow('banco fora');
    expect(stored.size).toBe(0);
    expect(order.filter((o) => o.startsWith('del:'))).toHaveLength(6);
  });
});

describe('formulário e exclusão', () => {
  it('lê o multipart: fotos e poses na mesma ordem, voz e o aceite só quando é "true"', async () => {
    const fd = new FormData();
    fd.set('name', 'Nanda');
    fd.set('consentName', 'Fernanda Souza Lima');
    fd.set('consentMode', 'on_behalf');
    fd.set('consentAccepted', 'on');
    fd.set('termVersion', 'v');
    fd.append('photo', new File([file(JPEG, 1)], 'a.jpg'));
    fd.append('pose', 'front');
    fd.append('photo', new File([file(PNG, 2)], 'b.png'));
    fd.append('pose', 'up');
    fd.append('photo', 'texto-não-é-arquivo');
    fd.set('voice', new File([file(WAV, 3)], 'voz.wav'));
    const u = await readCaptureForm(fd);
    expect(u.consentAccepted).toBe(false);
    expect(u.photos.map((p) => [p.pose, p.originalName, p.bytes.byteLength])).toEqual([['front', 'a.jpg', 64], ['up', 'b.png', 64]]);
    expect(u.voice?.originalName).toBe('voz.wav');
    fd.set('consentAccepted', 'true');
    fd.delete('voice');
    const v = await readCaptureForm(fd);
    expect(v.consentAccepted).toBe(true);
    expect(v.voice).toBeNull();
  });

  it('excluir apaga primeiro os arquivos e só depois os registros', async () => {
    repo.captureFiles.mockResolvedValue([{ storageProvider: 'memoria', storageKey: 'a.jpg' }, { storageProvider: 'memoria', storageKey: 'voz.webm' }]);
    expect(await removeCapture(deps, actor, 'pcap_x')).toEqual({ deletedFiles: 2 });
    expect(order).toEqual(['del:a.jpg', 'del:voz.webm', 'db:delete']);
    expect(repo.deleteCapture).toHaveBeenCalledWith(deps.db, { workspaceId: 'wsp_1', captureId: 'pcap_x', actorId: 'usr_autor' });
  });

  it('arquivos em outro storage: nada é apagado, nem arquivo nem registro', async () => {
    repo.captureFiles.mockResolvedValue([{ storageProvider: 's3', storageKey: 'a.jpg' }]);
    await fails(removeCapture(deps, actor, 'pcap_x'), 'CONFLICT', /outro storage/);
    expect(order).toEqual([]);
    expect(repo.deleteCapture).not.toHaveBeenCalled();
  });

  it('captura que não existe (ou de outro workspace) não apaga nada', async () => {
    repo.captureFiles.mockRejectedValue(new DomainError('NOT_FOUND', 'Apresentador não encontrado'));
    await fails(removeCapture(deps, actor, 'pcap_x'), 'NOT_FOUND', /não encontrado/);
    expect(order).toEqual([]);
  });

  it('a tela recebe os arquivos pela rota de assets e o estado "aguardando geração"', () => {
    const dto = captureDto({ id: 'pcap_1', name: 'Nanda', status: 'awaiting_generation', photos: [{ assetId: 'ast_1', pose: 'front' }], voiceAssetId: 'ast_v', voiceDurationSeconds: 42, consentName: 'Fernanda Souza Lima', consentMode: 'self', consentAt: '2026-11-22T15:00:00.000Z', consentTermVersion: 'v1', registeredBy: 'usr_1', registeredByName: 'Bruno Autor', createdAt: '2026-11-22T15:00:00.000Z' });
    expect(dto).toMatchObject({ status: 'awaiting_generation', photos: [{ pose: 'front', url: '/api/assets/ast_1' }], voiceUrl: '/api/assets/ast_v' });
    expect(dto).not.toHaveProperty('registeredBy');
  });
});
