import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getDb, presenterCaptures } from '@lms/db';
import { TemplateKeySchema } from '@lms/course-schema';
import { getStorage } from '@lms/media';
import { parseBody } from '@/server/http';
import { HttpError, requireEditor } from '@/server/viewer';
import { advanceGeneration, generationStatus, quoteGeneration, removeGeneration, startGeneration } from '@/server/presenter-generation';
import { captureIdOf, generationDeps, generationError, getGenerationProviders, providersUnavailable } from '../../_lib/generation';

export const runtime = 'nodejs';

type Ctx = { params: Promise<{ captureId: string }> };

/** Situação gravada da geração (não chama fornecedor). Só quem edita. */
export async function GET(_req: Request, ctx: Ctx) {
  try {
    const viewer = await requireEditor();
    const capture = await presenterCaptures.getCapture(getDb(), viewer.workspace.id, await captureIdOf(ctx));
    if (!capture) throw new HttpError(404, 'Apresentador não encontrado');
    return NextResponse.json({ status: generationStatus(capture) });
  } catch (e) {
    return generationError(e);
  }
}

const Fields = { role: z.string().trim().min(1, 'Diga o papel que aparece no letreiro.').max(60), pronoun: z.enum(['she', 'he', 'they']), studioKey: TemplateKeySchema };
const BodySchema = z.discriminatedUnion('action', [
  /** orçamento: nada é chamado no fornecedor */
  z.object({ action: z.literal('quote'), ...Fields }),
  /** aprovação da ação paga (4 visuais no HeyGen + clonagem de voz no ElevenLabs) e primeiro passo */
  z.object({ action: z.literal('approve'), confirmPaid: z.literal(true, { message: 'A geração é paga e precisa de aprovação explícita.' }), ...Fields }),
  /** próximo passo de uma geração já aprovada */
  z.object({ action: z.literal('advance'), retryFailed: z.boolean().default(false) }),
]);

/**
 * Gerar o avatar (HeyGen) e a voz clonada (ElevenLabs) de um apresentador real, a partir da captura autorizada.
 * `quote` → orçamento; `approve` (com `confirmPaid: true`) → grava a aprovação e dá o primeiro passo; `advance` →
 * próximo passo, sempre com as mesmas chaves de idempotência (repetir não paga de novo).
 */
export async function POST(req: Request, ctx: Ctx) {
  try {
    const viewer = await requireEditor();
    const captureId = await captureIdOf(ctx);
    const body = await parseBody(req, BodySchema);
    const providers = getGenerationProviders();
    if ('unavailable' in providers) return providersUnavailable(providers.unavailable);
    const db = getDb();
    const actor = { workspaceId: viewer.workspace.id, userId: viewer.user.id };
    if (body.action === 'quote') {
      const { action: _a, ...input } = body;
      return NextResponse.json({ requiresConfirmation: true, quote: await quoteGeneration(generationDeps(db, actor.workspaceId, providers, captureId), actor.workspaceId, captureId, input) });
    }
    if (body.action === 'approve') {
      const { action: _a, confirmPaid: _c, ...input } = body;
      const deps = generationDeps(db, actor.workspaceId, providers, captureId);
      await startGeneration(deps, actor, captureId, input);
      return NextResponse.json({ status: await advanceGeneration(deps, actor, captureId) }, { status: 201 });
    }
    const status = await advanceGeneration(generationDeps(db, actor.workspaceId, providers, body.retryFailed ? `${captureId}:retry:${Date.now()}` : captureId), actor, captureId, { retryFailed: body.retryFailed });
    return NextResponse.json({ status });
  } catch (e) {
    return generationError(e);
  }
}

/**
 * Apaga o avatar e a voz gerados (no fornecedor e na biblioteca) e devolve a captura a "aguardando geração". As
 * fotos, a amostra de voz e a autorização ficam; para apagar tudo, use `DELETE /api/library/presenter-captures/:id`.
 */
export async function DELETE(_req: Request, ctx: Ctx) {
  try {
    const viewer = await requireEditor();
    const captureId = await captureIdOf(ctx);
    const providers = getGenerationProviders();
    const r = await removeGeneration({ db: getDb(), providers: 'unavailable' in providers ? null : providers, storage: await getStorage() }, { workspaceId: viewer.workspace.id, userId: viewer.user.id }, captureId);
    return NextResponse.json(r);
  } catch (e) {
    return generationError(e);
  }
}
