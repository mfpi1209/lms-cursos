import { beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadPortrait } from '@lms/media';

/**
 * Retrato do apresentador na plataforma: só baixa do HeyGen (https, sem redirecionamento), até 10 MB, tipo pelos bytes;
 * falha nunca lança (a geração paga não cai); sucesso grava um asset de imagem e devolve `/api/assets/<id>`. Sem rede:
 * o `fetch` e o banco são simulados.
 */

const media = vi.hoisted(() => ({ findAssetsBySha256: vi.fn(), createAsset: vi.fn() }));
vi.mock('@lms/db', async () => {
  const actual = await vi.importActual<typeof import('@lms/db')>('@lms/db');
  return { ...actual, media: { ...actual.media, ...media } };
});

const { localizeCameraPortraits, savePortrait } = await import('./presenter-portraits');

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const HTML = new TextEncoder().encode('<!doctype html><html>oi</html>');
const URL_OK = 'https://files2.heygen.ai/avatar/v3/abc/preview.webp?Expires=9999999999&Signature=x';

let fetched: Array<{ url: string; redirect?: string }>;
let puts: string[];
let deletes: string[];
const storage = {
  provider: 'memoria',
  putObject: vi.fn(async (key: string) => { puts.push(key); return { key }; }),
  deleteObject: vi.fn(async (key: string) => void deletes.push(key)),
  head: vi.fn(),
  getStream: vi.fn(),
  getSignedUrl: vi.fn(),
};

function fetchReturning(body: Uint8Array | (() => never), init: { status?: number; headers?: Record<string, string> } = {}): typeof fetch {
  return (async (url: string | URL | Request, opts?: RequestInit) => {
    fetched.push({ url: String(url), redirect: opts?.redirect });
    if (typeof body === 'function') body();
    return new Response(Buffer.from(body as Uint8Array), { status: init.status ?? 200, headers: init.headers });
  }) as typeof fetch;
}

const deps = (f: typeof fetch) => ({ db: {} as never, storage: async () => storage, download: (url: string) => downloadPortrait(url, { fetchImpl: f }) });
const input = { workspaceId: 'wsp_1', userId: 'usr_1', url: URL_OK, name: 'cam_ana_esq' };

beforeEach(() => {
  fetched = [];
  puts = [];
  deletes = [];
  media.findAssetsBySha256.mockReset().mockResolvedValue([]);
  media.createAsset.mockReset().mockImplementation(async (_db, i: { storageKey: string }) => ({ id: 'ast_retrato1', ...i }));
  storage.putObject.mockClear();
});

describe('download conferido', () => {
  it('host que não é do HeyGen (ou http) é recusado sem nenhum pedido', async () => {
    const f = fetchReturning(PNG);
    expect(await savePortrait(deps(f), { ...input, url: 'https://exemplo.com/foto.png' })).toEqual({ erro: 'host não permitido: exemplo.com' });
    expect(await savePortrait(deps(f), { ...input, url: 'https://heygen.ai.exemplo.com/a.png' })).toMatchObject({ erro: expect.stringMatching(/host não permitido/) });
    expect(await savePortrait(deps(f), { ...input, url: 'http://files2.heygen.ai/a.png' })).toMatchObject({ erro: expect.stringMatching(/host não permitido/) });
    expect(fetched).toEqual([]);
    expect(puts).toEqual([]);
    expect(media.createAsset).not.toHaveBeenCalled();
  });

  it('tipo pelos bytes: HTML com nome de imagem é recusado', async () => {
    const r = await savePortrait(deps(fetchReturning(HTML, { headers: { 'content-type': 'image/webp' } })), input);
    expect(r).toEqual({ erro: 'o arquivo não é PNG, JPEG nem WebP' });
    expect(puts).toEqual([]);
  });

  it('acima de 10 MB é recusado (pelo cabeçalho, antes de ler, e pelo que foi lido)', async () => {
    const big = fetchReturning(PNG, { headers: { 'content-length': String(11 * 1024 * 1024) } });
    expect(await savePortrait(deps(big), input)).toEqual({ erro: 'imagem acima de 10 MB' });
    const lido = await downloadPortrait(URL_OK, { fetchImpl: fetchReturning(PNG), maxBytes: 8 });
    expect(lido).toEqual({ erro: 'imagem acima de 0 MB' });
    expect(puts).toEqual([]);
  });

  it('falha de rede, HTTP de erro e storage fora do ar voltam como erro, sem lançar', async () => {
    const offline = fetchReturning(() => { throw new TypeError('fetch failed'); });
    expect(await savePortrait(deps(offline), input)).toEqual({ erro: 'fetch failed' });
    expect(await savePortrait(deps(fetchReturning(new Uint8Array(), { status: 403 })), input)).toEqual({ erro: 'HTTP 403' });
    const quebrado = { ...deps(fetchReturning(PNG)), storage: async () => ({ ...storage, putObject: async () => { throw new Error('disco cheio'); } }) };
    expect(await savePortrait(quebrado, input)).toEqual({ erro: 'disco cheio' });
    expect(media.createAsset).not.toHaveBeenCalled();
  });

  it('não segue redirecionamento', async () => {
    await savePortrait(deps(fetchReturning(PNG)), input);
    expect(fetched).toEqual([{ url: URL_OK, redirect: 'error' }]);
  });
});

describe('guardar', () => {
  it('sucesso: um asset de imagem gerado, na pasta comum por sha256, e o endereço da plataforma', async () => {
    const r = await savePortrait(deps(fetchReturning(PNG)), input);
    expect(r).toEqual({ url: '/api/assets/ast_retrato1', createdAssetId: 'ast_retrato1' });
    expect(puts).toHaveLength(1);
    expect(puts[0]).toMatch(/^wsp_1\/image\/[0-9a-f]{2}\/[0-9a-f]{64}\.png$/);
    expect(media.createAsset.mock.calls[0]![1]).toMatchObject({ workspaceId: 'wsp_1', kind: 'image', source: 'generated', mimeType: 'image/png', storageProvider: 'memoria', createdBy: 'usr_1' });
    expect(media.createAsset.mock.calls[0]![1]).not.toHaveProperty('metadata');
  });

  it('mesmos bytes já guardados: reaproveita o asset (nada novo no storage)', async () => {
    media.findAssetsBySha256.mockResolvedValue([{ id: 'ast_ja' }]);
    expect(await savePortrait(deps(fetchReturning(PNG)), input)).toEqual({ url: '/api/assets/ast_ja' });
    expect(puts).toEqual([]);
  });

  it('pasta própria (apresentador real): nunca reaproveita, chave na pasta, e o objeto sai se a linha falhar', async () => {
    media.findAssetsBySha256.mockResolvedValue([{ id: 'ast_ja' }]);
    const r = await savePortrait(deps(fetchReturning(PNG)), { ...input, privateFolder: 'wsp_1/presenter-captures/pcap_1' });
    expect(r).toEqual({ url: '/api/assets/ast_retrato1', createdAssetId: 'ast_retrato1' });
    expect(puts).toEqual(['wsp_1/presenter-captures/pcap_1/retrato-cam_ana_esq.png']);
    media.createAsset.mockRejectedValueOnce(new Error('banco fora'));
    expect(await savePortrait(deps(fetchReturning(PNG)), { ...input, privateFolder: 'wsp_1/presenter-captures/pcap_1' })).toEqual({ erro: 'banco fora' });
    expect(deletes).toEqual(['wsp_1/presenter-captures/pcap_1/retrato-cam_ana_esq.png']);
  });

  it('endereço que já é da plataforma não é baixado', async () => {
    const f = fetchReturning(PNG);
    expect(await savePortrait(deps(f), { ...input, url: '/api/assets/ast_x' })).toEqual({ url: '/api/assets/ast_x' });
    expect(fetched).toEqual([]);
  });
});

describe('câmeras', () => {
  it('cada link é baixado uma vez; câmera sem retrato fica sem previewUrl (o link externo não é gravado) e ganha nota', async () => {
    const save = vi.fn(async (i: { url: string; name: string }) => (i.url.includes('ruim') ? { erro: 'HTTP 403' } : { url: `/api/assets/ast_${i.name}`, createdAssetId: `ast_${i.name}` }));
    const r = await localizeCameraPortraits(save, [
      { id: 'cam_esq', previewUrl: URL_OK },
      { id: 'cam_dir', previewUrl: URL_OK },
      { id: 'cam_34', previewUrl: 'https://files2.heygen.ai/ruim.webp' },
      { id: 'cam_local', previewUrl: '/api/assets/ast_local' },
      { id: 'cam_sem' },
    ], { workspaceId: 'wsp_1' });
    expect(save).toHaveBeenCalledTimes(2);
    expect(r.cameras).toEqual([
      { id: 'cam_esq', previewUrl: '/api/assets/ast_cam_esq' },
      { id: 'cam_dir', previewUrl: '/api/assets/ast_cam_esq' },
      { id: 'cam_34' },
      { id: 'cam_local', previewUrl: '/api/assets/ast_local' },
      { id: 'cam_sem' },
    ]);
    expect(r.createdAssetIds).toEqual(['ast_cam_esq']);
    expect(r.notes).toEqual([expect.stringMatching(/cam_34.*HTTP 403.*sem retrato/)]);
  });
});
