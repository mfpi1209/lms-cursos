import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getDb, presenterCaptures } from '@lms/db';
import { TemplateKeySchema } from '@lms/course-schema';
import { getStorage, STYLING_BEARD, STYLING_COLORS, STYLING_HAIR, STYLING_LIGHTING, STYLING_MAKEUP, STYLING_MAX_OPTIONS, STYLING_NOTE_MAX, STYLING_OUTFITS, STYLING_SKIN } from '@lms/media';
import { parseBody } from '@/server/http';
import { HttpError, requireEditor } from '@/server/viewer';
import { advanceGeneration, chooseStyling, generationStatus, quoteGeneration, quoteStyling, removeGeneration, requestStyling, skipStyling, startGeneration } from '@/server/presenter-generation';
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

const Fields = { role: z.string().trim().min(1, 'Diga o papel que aparece no letreiro.').max(60), pronoun: z.enum(['she', 'he', 'they']), studioKey: TemplateKeySchema, styling: z.boolean().default(false) };
/** opções da produção do visual: só valores das listas fechadas; a observação é curta e saneada no servidor */
const StylingOptionsSchema = z.object({
  outfit: z.enum(STYLING_OUTFITS),
  color: z.enum(STYLING_COLORS).optional(),
  hair: z.enum(STYLING_HAIR),
  beard: z.enum(STYLING_BEARD),
  makeup: z.enum(STYLING_MAKEUP),
  lighting: z.enum(STYLING_LIGHTING),
  skin: z.enum(STYLING_SKIN),
  note: z.string().max(STYLING_NOTE_MAX * 2).optional(),
});
const StylingFields = { options: StylingOptionsSchema, count: z.number().int().min(1).max(STYLING_MAX_OPTIONS) };
const BodySchema = z.discriminatedUnion('action', [
  /** orçamento: nada é chamado no fornecedor */
  z.object({ action: z.literal('quote'), ...Fields }),
  /** aprovação da ação paga (4 visuais no HeyGen + clonagem de voz no ElevenLabs) e primeiro passo */
  z.object({ action: z.literal('approve'), confirmPaid: z.literal(true, { message: 'A geração é paga e precisa de aprovação explícita.' }), ...Fields }),
  /** próximo passo de uma geração já aprovada */
  z.object({ action: z.literal('advance'), retryFailed: z.boolean().default(false) }),
  /** produção do visual: orçamento das opções (nada é chamado) */
  z.object({ action: z.literal('styling_quote'), ...StylingFields }),
  /** produção do visual: pedir as opções (cada uma é uma imagem paga) */
  z.object({ action: z.literal('styling_request'), confirmPaid: z.literal(true, { message: 'Cada opção de visual é paga e precisa de aprovação explícita.' }), ...StylingFields }),
  /** produção do visual: usar uma opção, com a marcação de que a pessoa viu e aprovou (conferida no servidor) */
  z.object({ action: z.literal('styling_choose'), optionId: z.string().min(1).max(60), personApproved: z.boolean().default(false), confirmPaid: z.boolean().default(false) }),
  /** produção do visual: seguir sem (geração) ou desistir da troca (apresentador pronto) */
  z.object({ action: z.literal('styling_skip') }),
]);

/**
 * Gerar o avatar (HeyGen) e a voz clonada (ElevenLabs) de um apresentador real, a partir da captura autorizada.
 * `quote` → orçamento; `approve` (com `confirmPaid: true`) → grava a aprovação e dá o primeiro passo; `advance` →
 * próximo passo, sempre com as mesmas chaves de idempotência (repetir não paga de novo). Produção do visual:
 * `styling_quote` → orçamento das opções; `styling_request` (com `confirmPaid: true`) → pede as opções;
 * `styling_choose` (com `personApproved: true`; numa troca de visual, também `confirmPaid: true`) → usa uma;
 * `styling_skip` → segue sem produção ou desiste da troca.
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
    if (body.action === 'styling_quote') {
      const { action: _a, ...input } = body;
      return NextResponse.json({ requiresConfirmation: true, quote: await quoteStyling(generationDeps(db, actor.workspaceId, providers, captureId), actor.workspaceId, captureId, input) });
    }
    if (body.action === 'styling_request') {
      const { action: _a, confirmPaid: _c, ...input } = body;
      return NextResponse.json({ status: await requestStyling(generationDeps(db, actor.workspaceId, providers, captureId), actor, captureId, input) }, { status: 201 });
    }
    if (body.action === 'styling_choose') {
      const { action: _a, ...input } = body;
      return NextResponse.json({ status: await chooseStyling(generationDeps(db, actor.workspaceId, providers, captureId), actor, captureId, input) });
    }
    if (body.action === 'styling_skip') return NextResponse.json({ status: await skipStyling({ db }, actor, captureId) });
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
