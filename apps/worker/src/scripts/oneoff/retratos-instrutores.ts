/**
 * Preenche o retrato dos instrutores da biblioteca que estão SEM retrato na plataforma (sem `data.previewUrl`, câmeras
 * sem `previewUrl`, ou ainda com o link do HeyGen, que vence em dias), e copia para os RASCUNHOS dos cursos que usam
 * aqueles visuais. Mesmo princípio de `localizar-retratos.ts`: a imagem é baixada UMA vez (só de hosts do HeyGen, até
 * 10 MB, tipo pelos bytes), guardada como asset (`/api/assets/<id>`) e nunca se grava o link do provedor.
 *
 * De onde vem a imagem, na ordem:
 *   1) um retrato local que já existe para o MESMO visual (`lookId`) noutro curso ou noutro instrutor: reaproveita o
 *      asset, nada é baixado;
 *   2) a prévia do visual no HeyGen (`getLookGeneration(lookId)`, a consulta do visual: não gera nada e não é cobrada),
 *      pelo `lookId` das câmeras ou, sem câmeras, pelo `baseLookId`; o link antigo gravado entra como segunda opção.
 *
 * Onde mexe (só estes campos):
 *   - instrutor (`library_templates`, tipo `presenter`): `data.previewUrl` e `data.cameraKits[].cameras[].previewUrl`;
 *   - rascunhos dos cursos não arquivados: `presentation.cameras[].previewUrl` (casando por `lookId`) e
 *     `presentation.avatarPreviewUrl` (a câmera do `avatarId`, senão a primeira com retrato).
 * Não publica, não mexe em versões publicadas, em instrutores de pessoa real (o retrato deles é da geração, que o apaga
 * junto com a captura) nem em visuais de demonstração (`sim_*`).
 *
 *   set -a; . ./.env; set +a; ./apps/worker/node_modules/.bin/tsx apps/worker/src/scripts/oneoff/retratos-instrutores.ts [--apply]
 * Sem `--apply` só consulta, baixa para conferir (nada é gravado no banco nem no storage) e diz o que faria. Repetir é seguro.
 */
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getDb, schema as s, media, authoring } from '@lms/db';
import { CourseDocumentSchema, externalHostOf } from '@lms/course-schema';
import { getStorage, downloadPortrait, ALLOWED_MEDIA, HeyGenLooksAdapter } from '@lms/media';

const APPLY = process.argv.includes('--apply');
const isLocal = (u: unknown): u is string => typeof u === 'string' && u.startsWith('/api/assets/');
const isSim = (lookId: string) => lookId.startsWith('sim_');

type Cam = { id: string; lookId?: string; previewUrl?: string; status?: string; zone?: string; generationId?: string };
type PresenterData = { name?: string; previewUrl?: string; baseLookId?: string; cameraKits?: Array<{ studioKey: string; cameras?: Cam[] }>; realPerson?: unknown };
type Pres = { avatarId?: string; avatarPreviewUrl?: string; cameras?: Cam[] };

/** JSON com as chaves em ordem (o esquema reordena as chaves; a comparação é do conteúdo) */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : x));

async function main() {
  const db = getDb();
  const key = process.env.HEYGEN_API_KEY;
  const heygen = key ? new HeyGenLooksAdapter(key) : null;
  const templates = (await db.select().from(s.libraryTemplates).where(eq(s.libraryTemplates.kind, 'presenter'))).filter((t) => !t.archivedAt);
  const courses = (await db.select({ id: s.courses.id, title: s.courses.title, status: s.courses.status, workspaceId: s.courses.workspaceId }).from(s.courses)).filter((c) => c.status !== 'archived');
  const drafts = new Map((await db.select().from(s.courseDrafts)).map((d) => [d.courseId, d]));
  const admin = (await db.select({ id: s.user.id }).from(s.user).where(eq(s.user.email, 'admin@demo.local')))[0]?.id;

  // 1) retratos locais que já existem, por visual (workspace + lookId)
  const localByLook = new Map<string, { url: string; from: string }>();
  const k = (ws: string, lookId: string) => `${ws}|${lookId}`;
  for (const c of courses) {
    const pres = (drafts.get(c.id)?.document as { presentation?: Pres } | undefined)?.presentation;
    for (const cam of pres?.cameras ?? []) if (cam.lookId && isLocal(cam.previewUrl) && !localByLook.has(k(c.workspaceId, cam.lookId))) localByLook.set(k(c.workspaceId, cam.lookId), { url: cam.previewUrl, from: `curso "${c.title}"` });
  }
  for (const t of templates) {
    for (const kit of (t.data as PresenterData).cameraKits ?? []) for (const cam of kit.cameras ?? []) if (cam.lookId && isLocal(cam.previewUrl) && !localByLook.has(k(t.workspaceId, cam.lookId))) localByLook.set(k(t.workspaceId, cam.lookId), { url: cam.previewUrl, from: `instrutor ${t.key}` });
  }

  // 2) resolve um visual: reaproveita, senão consulta no HeyGen, baixa, confere e (com --apply) guarda
  const storage = APPLY ? await getStorage() : null;
  const resolved = new Map<string, { url: string; how: string } | { erro: string }>();
  let baixadas = 0;
  let reaproveitadas = 0;
  async function resolve(ws: string, lookId: string, alt: { generationId?: string; oldUrl?: string; name: string }) {
    const id = k(ws, lookId);
    const cached = resolved.get(id);
    if (cached) return cached;
    let out: { url: string; how: string } | { erro: string };
    const local = localByLook.get(id);
    if (local) {
      out = { url: local.url, how: `reaproveitado de ${local.from}` };
      reaproveitadas++;
    } else if (!heygen) out = { erro: 'sem HEYGEN_API_KEY para consultar a prévia' };
    else {
      let preview: string | undefined;
      let consulta = '';
      for (const q of [lookId, alt.generationId].filter((x): x is string => !!x && !isSim(x))) {
        try {
          preview = (await heygen.getLookGeneration(q)).previewUrl;
          if (preview) break;
          consulta = 'o HeyGen não devolveu prévia';
        } catch (e) {
          consulta = `consulta: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}`;
        }
      }
      const links = [preview, externalHostOf(alt.oldUrl) ? alt.oldUrl : undefined].filter((x): x is string => !!x);
      if (!links.length) out = { erro: consulta || 'sem prévia' };
      else {
        const r = await downloadPortrait(links);
        if ('erro' in r) out = { erro: `${r.erro}${consulta ? `; ${consulta}` : ''}` };
        else {
          const sha256 = createHash('sha256').update(r.bytes).digest('hex');
          const [same] = await media.findAssetsBySha256(db, ws, sha256, 'image');
          const kb = `${r.mime}, ${Math.round(r.bytes.byteLength / 1024)} KB`;
          if (same) {
            out = { url: `/api/assets/${same.id}`, how: `mesmos bytes já guardados (${kb})` };
            reaproveitadas++;
          } else if (APPLY && storage) {
            const ext = ALLOWED_MEDIA[r.mime]!.ext;
            const storageKey = `${ws}/image/${sha256.slice(0, 2)}/${sha256}.${ext}`;
            await storage.putObject(storageKey, r.bytes, r.mime);
            const row = await media.createAsset(db, { workspaceId: ws, kind: 'image', source: 'generated', mimeType: r.mime, sizeBytes: r.bytes.byteLength, storageProvider: storage.provider, storageKey, originalName: `retrato-${alt.name}.${ext}`.slice(0, 200), sha256, ...(admin ? { createdBy: admin } : {}) });
            out = { url: `/api/assets/${row.id}`, how: `baixado do HeyGen (${kb})` };
            baixadas++;
          } else {
            out = { url: '/api/assets/(novo)', how: `baixaria do HeyGen (${kb}, conferido)` };
            baixadas++;
          }
        }
      }
    }
    resolved.set(id, out);
    if ('url' in out && out.url !== '/api/assets/(novo)') localByLook.set(id, { url: out.url, from: 'esta execução' });
    return out;
  }

  // 3) instrutores sem retrato local
  const falhas: string[] = [];
  let nTpl = 0;
  const pulados: string[] = [];
  for (const t of templates) {
    const data = structuredClone(t.data) as PresenterData;
    const cams = (data.cameraKits ?? []).flatMap((kit) => kit.cameras ?? []);
    const missing = !isLocal(data.previewUrl) || cams.some((c) => c.lookId && !isLocal(c.previewUrl));
    if (!missing) continue;
    if (data.realPerson) {
      pulados.push(`${t.key} (pessoa real: o retrato é da geração)`);
      continue;
    }
    const ready = cams.filter((c) => c.lookId && !isSim(c.lookId) && (c.status ?? 'ready') === 'ready');
    if (!ready.length && (!data.baseLookId || isSim(data.baseLookId))) {
      pulados.push(`${t.key} (sem visual real para consultar)`);
      continue;
    }
    const linhas: string[] = [];
    let mudou = 0;
    for (const cam of ready) {
      if (isLocal(cam.previewUrl)) continue;
      const r = await resolve(t.workspaceId, cam.lookId!, { generationId: cam.generationId, oldUrl: cam.previewUrl, name: cam.id });
      if ('erro' in r) {
        falhas.push(`${t.key} › ${cam.id} (${cam.lookId}): ${r.erro}`);
        // o link externo vencido não fica gravado
        if (externalHostOf(cam.previewUrl)) {
          delete cam.previewUrl;
          mudou++;
        }
        continue;
      }
      cam.previewUrl = r.url;
      mudou++;
      linhas.push(`${cam.id}: ${r.how}`);
    }
    if (!isLocal(data.previewUrl)) {
      const main = ready.find((c) => c.zone === 'center' && isLocal(c.previewUrl)) ?? ready.find((c) => isLocal(c.previewUrl) || c.previewUrl === '/api/assets/(novo)');
      if (main?.previewUrl) {
        data.previewUrl = main.previewUrl;
        mudou++;
        linhas.push(`retrato do instrutor: o da câmera ${main.id}`);
      } else if (data.baseLookId && !isSim(data.baseLookId)) {
        const r = await resolve(t.workspaceId, data.baseLookId, { oldUrl: data.previewUrl, name: `${t.key}-base` });
        if ('erro' in r) falhas.push(`${t.key} › visual base (${data.baseLookId}): ${r.erro}`);
        else {
          data.previewUrl = r.url;
          mudou++;
          linhas.push(`retrato do instrutor: visual base, ${r.how}`);
        }
      }
      if (!isLocal(data.previewUrl) && data.previewUrl !== '/api/assets/(novo)' && externalHostOf(data.previewUrl)) {
        delete data.previewUrl;
        mudou++;
      }
    }
    if (!mudou) continue;
    nTpl++;
    if (APPLY) await db.update(s.libraryTemplates).set({ data: data as typeof t.data, updatedAt: new Date() }).where(eq(s.libraryTemplates.id, t.id));
    console.log(`  ${APPLY ? '✓' : '·'} instrutor ${t.key} (${data.name ?? t.name}): ${linhas.length ? linhas.join('; ') : 'só tira o link vencido'}`);
  }

  // 4) rascunhos dos cursos que usam esses visuais (ou que têm um visual com retrato local noutro curso)
  let nDrafts = 0;
  const semRetrato: string[] = [];
  for (const c of courses) {
    const d = drafts.get(c.id);
    if (!d) continue;
    const doc = structuredClone(d.document) as unknown as { presentation?: Pres };
    const pres = doc.presentation;
    if (!pres?.cameras?.length) continue;
    const linhas: string[] = [];
    for (const cam of pres.cameras) {
      if (!cam.lookId || isLocal(cam.previewUrl)) continue;
      const r = resolved.get(k(c.workspaceId, cam.lookId));
      const local = r && 'url' in r ? r.url : localByLook.get(k(c.workspaceId, cam.lookId))?.url;
      if (!local) continue;
      cam.previewUrl = local;
      linhas.push(cam.id);
    }
    if (!isLocal(pres.avatarPreviewUrl)) {
      const main = pres.cameras.find((x) => x.lookId === pres.avatarId && (isLocal(x.previewUrl) || x.previewUrl === '/api/assets/(novo)')) ?? pres.cameras.find((x) => isLocal(x.previewUrl) || x.previewUrl === '/api/assets/(novo)');
      if (main?.previewUrl) {
        pres.avatarPreviewUrl = main.previewUrl;
        linhas.push(`retrato (câmera ${main.id})`);
      }
    }
    if (!linhas.length) {
      if (!isLocal(pres.avatarPreviewUrl) && !pres.cameras.some((x) => isLocal(x.previewUrl))) semRetrato.push(c.title);
      continue;
    }
    // o salvamento passa o documento pelo esquema: confere que isso, sozinho, não muda nada além destes campos
    const before = CourseDocumentSchema.safeParse(d.document);
    const after = CourseDocumentSchema.safeParse(doc);
    if (!before.success || !after.success) {
      console.log(`  ✗ ${c.title}: documento não passa no esquema; não mexi`);
      continue;
    }
    const neutro = structuredClone(before.data) as unknown as { presentation: Pres };
    neutro.presentation.avatarPreviewUrl = pres.avatarPreviewUrl;
    neutro.presentation.cameras = (neutro.presentation.cameras ?? []).map((x, i) => ({ ...x, previewUrl: pres.cameras![i]?.previewUrl }));
    if (canon(neutro) !== canon(after.data)) {
      console.log(`  ✗ ${c.title}: a troca mudaria mais do que os retratos; não mexi`);
      continue;
    }
    nDrafts++;
    if (APPLY) {
      const out = await authoring.saveDraft(db, { courseId: c.id, document: doc, expectedRevision: d.revision, userId: d.updatedBy, origin: 'script', note: 'retratos do apresentador guardados na plataforma' });
      console.log(`  ✓ ${c.title} [${c.status}]: ${linhas.join(', ')}; rascunho ${d.revision} → ${out.revision}`);
    } else console.log(`  · ${c.title} [${c.status}]: ${linhas.join(', ')} (relatório)`);
  }

  console.log(`[retratos-instrutores] ${APPLY ? 'gravado' : 'faria'}: ${nTpl} instrutor(es), ${nDrafts} rascunho(s); imagens ${APPLY ? 'baixadas' : 'a baixar'} ${baixadas}, reaproveitadas ${reaproveitadas}${APPLY ? '. Nada foi publicado.' : ' (sem --apply: nada foi gravado)'}`);
  if (pulados.length) console.log(`[retratos-instrutores] deixados como estão: ${pulados.join('; ')}`);
  if (falhas.length) {
    console.log(`[retratos-instrutores] sem conseguir: ${falhas.length}`);
    for (const f of falhas) console.log(`  ✗ ${f}`);
  }
  if (semRetrato.length) console.log(`[retratos-instrutores] cursos que continuam sem retrato: ${semRetrato.join('; ')}`);
  if (falhas.length) process.exitCode = 2;
}
main().then(() => process.exit(), (e) => { console.error(`[retratos-instrutores] erro: ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });
