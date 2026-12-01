import { ALLOWED_MEDIA, MAX_UPLOAD_BYTES, sniffMime } from './sniff';

/**
 * Retrato de apresentador vindo do provedor (`files2.heygen.ai/…`, link ASSINADO que vence em poucos dias). A regra do
 * projeto é guardar a imagem na plataforma (`/api/assets/<id>`) e nunca gravar o link do provedor: ele quebra quando
 * vence e mandaria o navegador do aluno a um terceiro. Aqui fica só o DOWNLOAD conferido (sem banco nem storage), usado
 * pelo servidor da web ao terminar uma geração e pelo script `localizar-retratos.ts`.
 *
 * Conferências: só https, só hosts do HeyGen, sem seguir redirecionamento, tempo limite, até 10 MB (o limite de imagem
 * do estúdio) e o tipo pelos BYTES (PNG, JPEG ou WebP), não pelo Content-Type.
 */

/** hosts de onde se aceita baixar retrato (imagem de apresentador do provedor) */
export function isPortraitHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'heygen.ai' || h.endsWith('.heygen.ai');
}

export const PORTRAIT_MAX_BYTES = MAX_UPLOAD_BYTES.image;
export const PORTRAIT_TIMEOUT_MS = 30_000;

/** `Expires` da assinatura (segundos), 0 quando não há */
export function portraitExpiry(url: string): number {
  try {
    return Number(new URL(url).searchParams.get('Expires') ?? 0) || 0;
  } catch {
    return 0;
  }
}

export type PortraitDownload = { bytes: Uint8Array; mime: string } | { erro: string };

/**
 * Baixa UMA vez o retrato. Com várias assinaturas da mesma imagem, tenta da que vence por último; o primeiro link de
 * host não permitido encerra (nada é baixado de fora do HeyGen). Nunca lança: a falha volta como `{ erro }` em pt-BR.
 */
export async function downloadPortrait(urls: string | string[], opts: { fetchImpl?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {}): Promise<PortraitDownload> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? PORTRAIT_MAX_BYTES;
  const list = (Array.isArray(urls) ? urls : [urls]).filter(Boolean);
  let ultimo = 'sem link';
  for (const url of [...list].sort((a, b) => portraitExpiry(b) - portraitExpiry(a))) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { erro: 'link inválido' };
    }
    if (parsed.protocol !== 'https:' || !isPortraitHost(parsed.hostname)) return { erro: `host não permitido: ${parsed.hostname || url.slice(0, 40)}` };
    try {
      const res = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(opts.timeoutMs ?? PORTRAIT_TIMEOUT_MS) });
      if (!res.ok) {
        const exp = portraitExpiry(url);
        ultimo = `HTTP ${res.status}${exp && exp * 1000 < Date.now() ? ' (link vencido)' : ''}`;
        continue;
      }
      // o tamanho declarado já recusa antes de ler; o lido é conferido de novo (o cabeçalho pode faltar ou mentir)
      const declared = Number(res.headers.get('content-length') ?? 0);
      if (declared > maxBytes) {
        ultimo = `imagem acima de ${Math.round(maxBytes / 1024 / 1024)} MB`;
        continue;
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > maxBytes) {
        ultimo = `imagem acima de ${Math.round(maxBytes / 1024 / 1024)} MB`;
        continue;
      }
      const mime = sniffMime(bytes.subarray(0, 32));
      if (!mime || ALLOWED_MEDIA[mime]?.kind !== 'image') {
        ultimo = 'o arquivo não é PNG, JPEG nem WebP';
        continue;
      }
      return { bytes, mime };
    } catch (e) {
      ultimo = e instanceof Error ? e.message : String(e);
    }
  }
  return { erro: ultimo };
}
