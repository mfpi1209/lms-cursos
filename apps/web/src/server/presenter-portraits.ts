import { createHash } from 'node:crypto';
import { media as mediaRepo, type DbOrTx } from '@lms/db';
import { externalHostOf } from '@lms/course-schema';
import { ALLOWED_MEDIA, downloadPortrait, getStorage, type PortraitDownload, type StorageAdapter } from '@lms/media';

/**
 * Retrato do apresentador na PLATAFORMA. Ao terminar uma geração (instrutor novo ou apresentador real), as prévias das
 * câmeras chegam como links do HeyGen (`files2.heygen.ai/…`), assinados e com prazo de poucos dias. A regra do projeto
 * é nunca gravar esse link: a imagem é baixada UMA vez (download conferido de `@lms/media`), guardada como asset de
 * imagem do workspace e o endereço gravado é `/api/assets/<id>`.
 *
 * Falha no download NUNCA derruba a geração (ela é paga e já terminou): a câmera fica sem retrato, com uma nota, e o
 * link externo não é gravado. Quem chama decide não chamar nada em modo de demonstração.
 */

export type SavedPortrait = { url: string; /** asset criado nesta chamada (ausente quando reaproveitou um já guardado) */ createdAssetId?: string } | { erro: string };

export interface SavePortraitInput {
  workspaceId: string;
  userId?: string;
  url: string;
  /** nome do arquivo (sem extensão), ex.: o id da câmera */
  name: string;
  /**
   * Pasta própria (ex.: a da captura do apresentador real): o arquivo vai para `<pasta>/<name>.<ext>` e nunca é
   * reaproveitado nem compartilhado, para poder ser apagado junto com a captura. Sem pasta, vai para a pasta comum por
   * sha256 e reaproveita o asset que já tiver os mesmos bytes.
   */
  privateFolder?: string;
}

export type SavePortrait = (input: SavePortraitInput) => Promise<SavedPortrait>;

export interface PortraitDeps {
  db: DbOrTx;
  storage: () => Promise<StorageAdapter>;
  download?: (url: string) => Promise<PortraitDownload>;
}

/** Baixa (uma vez), confere e guarda. Nunca lança: qualquer falha volta como `{ erro }`. */
export async function savePortrait(deps: PortraitDeps, input: SavePortraitInput): Promise<SavedPortrait> {
  try {
    // já é da plataforma: nada a fazer
    if (!externalHostOf(input.url)) return { url: input.url };
    const r = await (deps.download ?? downloadPortrait)(input.url);
    if ('erro' in r) return { erro: r.erro };
    const sha256 = createHash('sha256').update(r.bytes).digest('hex');
    if (!input.privateFolder) {
      const [same] = await mediaRepo.findAssetsBySha256(deps.db, input.workspaceId, sha256, 'image');
      if (same) return { url: `/api/assets/${same.id}` };
    }
    const ext = ALLOWED_MEDIA[r.mime]!.ext;
    const safeName = input.name.replace(/[^0-9A-Za-z_-]/g, '').slice(0, 80) || 'retrato';
    const key = input.privateFolder ? `${input.privateFolder}/retrato-${safeName}.${ext}` : `${input.workspaceId}/image/${sha256.slice(0, 2)}/${sha256}.${ext}`;
    const storage = await deps.storage();
    await storage.putObject(key, r.bytes, r.mime);
    try {
      const row = await mediaRepo.createAsset(deps.db, {
        workspaceId: input.workspaceId,
        kind: 'image',
        source: 'generated',
        mimeType: r.mime,
        sizeBytes: r.bytes.byteLength,
        storageProvider: storage.provider,
        storageKey: key,
        originalName: `retrato-${safeName}.${ext}`.slice(0, 200),
        sha256,
        ...(input.userId ? { createdBy: input.userId } : {}),
      });
      return { url: `/api/assets/${row.id}`, createdAssetId: row.id };
    } catch (e) {
      // pasta própria: o objeto não é de mais ninguém, então não fica órfão (a pasta comum pode ser de outro asset)
      if (input.privateFolder) await storage.deleteObject(key).catch(() => undefined);
      throw e;
    }
  } catch (e) {
    return { erro: e instanceof Error ? e.message.slice(0, 200) : 'falha ao guardar' };
  }
}

/** A função de produção (storage do ambiente, download real). */
export function portraitSaver(db: DbOrTx): SavePortrait {
  return (input) => savePortrait({ db, storage: getStorage }, input);
}

/**
 * Troca as prévias externas das câmeras pelos retratos na plataforma. Cada link é baixado uma vez (câmeras com o
 * mesmo link dividem o resultado). Câmera cujo retrato não veio fica SEM `previewUrl` (o link externo não é gravado),
 * e uma nota diz qual. Devolve os assets criados (para quem precisa apagá-los depois).
 */
export async function localizeCameraPortraits<T extends { id: string; previewUrl?: string }>(
  save: SavePortrait,
  cameras: T[],
  ctx: { workspaceId: string; userId?: string; privateFolder?: string },
): Promise<{ cameras: T[]; createdAssetIds: string[]; notes: string[] }> {
  const byUrl = new Map<string, Promise<SavedPortrait>>();
  const createdAssetIds: string[] = [];
  const notes: string[] = [];
  const out: T[] = [];
  for (const cam of cameras) {
    const url = cam.previewUrl;
    if (!url || !externalHostOf(url)) {
      out.push(cam);
      continue;
    }
    let p = byUrl.get(url);
    const first = !p;
    if (!p) {
      p = save({ workspaceId: ctx.workspaceId, ...(ctx.userId ? { userId: ctx.userId } : {}), url, name: cam.id, ...(ctx.privateFolder ? { privateFolder: ctx.privateFolder } : {}) });
      byUrl.set(url, p);
    }
    const r = await p;
    const next = { ...cam };
    if ('erro' in r) {
      delete next.previewUrl;
      notes.push(`retrato de ${cam.id} não foi guardado na plataforma (${r.erro}); a câmera fica sem retrato`);
    } else {
      next.previewUrl = r.url;
      if (first && r.createdAssetId) createdAssetIds.push(r.createdAssetId);
    }
    out.push(next);
  }
  return { cameras: out, createdAssetIds, notes };
}
