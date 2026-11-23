import { notFound, redirect } from 'next/navigation';
import { getDb, identity, library, presenterCaptures } from '@lms/db';
import type { TemplateDataByKind } from '@lms/course-schema';
import { requireStaff } from '@/server/viewer';
import { Badge } from '@/components/ui/card';
import { generationStatus, stylingCatalog } from '@/server/presenter-generation';
import { LibraryCrumbs } from '@/components/studio/library/crumbs';
import { PresenterGeneration } from '@/components/studio/library/presenter-generation';
import { LIBRARY_BASE, REAL_PRESENTERS_PATH } from '@/components/studio/library/sections';

export const metadata = { title: 'Apresentador real' };
export const dynamic = 'force-dynamic';

const STATUS_LABEL = { awaiting_generation: 'aguardando geração', generating: 'gerando', ready: 'pronto', failed: 'falhou' } as const;

/**
 * Um apresentador real: o que foi capturado e a geração do avatar (HeyGen) e da voz clonada (ElevenLabs). A geração é
 * paga e envia dados da pessoa a fornecedores: orçamento primeiro, aprovação explícita depois. Só quem edita.
 */
export default async function RealPresenterPage({ params }: { params: Promise<{ captureId: string }> }) {
  const viewer = await requireStaff();
  if (!identity.canEdit(viewer.role)) redirect(REAL_PRESENTERS_PATH);
  const { captureId } = await params;
  if (!/^pcap_[0-9a-z]{8,40}$/.test(captureId)) notFound();
  const db = getDb();
  const capture = await presenterCaptures.getCapture(db, viewer.workspace.id, captureId);
  if (!capture) notFound();
  const studios = (await library.listTemplates(db, viewer.workspace.id, { kind: 'studio' }))
    .filter((t) => (t.data as TemplateDataByKind['studio']).mode === 'zones' && (t.data as TemplateDataByKind['studio']).imageAssetId)
    .map((t) => ({ key: t.key, name: t.name, previewUrl: library.publicTemplate(t).previewUrl }));
  const day = new Date(capture.consentAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <section className="space-y-3">
        <LibraryCrumbs trail={[{ label: 'Cursos', href: '/estudio' }, { label: 'Modelos', href: LIBRARY_BASE }, { label: 'Apresentadores reais', href: REAL_PRESENTERS_PATH }, { label: capture.name }]} />
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl sm:text-4xl">{capture.name}</h1>
          <Badge tone={capture.status === 'ready' ? 'success' : capture.status === 'failed' ? 'danger' : 'warning'}>{STATUS_LABEL[capture.status]}</Badge>
        </div>
        <p className="max-w-prose text-fg-muted">
          Pessoa real. {capture.photos.length} fotos e {capture.voiceTakes.length === 1 ? 'uma gravação de voz' : `${capture.voiceTakes.length} gravações de voz`}, com autorização de {capture.consentName} em {day}
          {capture.consentMode === 'on_behalf' ? ' (registro feito em nome da pessoa)' : ''}.
        </p>
      </section>
      <PresenterGeneration captureId={capture.id} name={capture.name} consentName={capture.consentName} studios={studios} catalog={stylingCatalog()} initial={generationStatus(capture)} />
    </div>
  );
}
