'use client';

import * as React from 'react';
import type { TemplateDataByKind } from '@lms/course-schema';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/card';
import type { LibraryItem } from './kit-cards';

/**
 * Peças visuais dos cartões da biblioteca: imagem primeiro (retrato, estúdio, câmeras), voz com amostra e um bloco
 * "Detalhes" recolhido com o que é técnico (chaves, ids de câmera, prompts).
 */

type Camera = TemplateDataByKind['presenter']['cameraKits'][number]['cameras'][number];

const ZONE_ORDER: Record<string, number> = { left: 0, right: 1, center: 2 };
const ZONE_LABEL: Record<string, string> = { left: 'Esquerda', right: 'Direita', center: '3/4' };

/** Rótulo curto de uma câmera (Esquerda, Direita, 3/4); sem zona, o nome dela. */
export const cameraLabel = (c: Pick<Camera, 'zone' | 'name' | 'id'>): string => (c.zone ? ZONE_LABEL[c.zone] : undefined) ?? (c.name || c.id);

/** Câmeras na ordem Esquerda, Direita, 3/4 (sem zona vão ao fim, na ordem original). */
export function sortCameras(cameras: readonly Camera[]): Camera[] {
  return [...cameras].sort((a, b) => (a.zone ? ZONE_ORDER[a.zone] ?? 9 : 9) - (b.zone ? ZONE_ORDER[b.zone] ?? 9 : 9));
}

/** Imagem que cai para o `fallback` quando não há endereço ou ele não carrega (link vencido, asset apagado). */
export function SafeImage({ src, alt, className, fallback }: { src?: string | null; alt: string; className?: string; fallback: React.ReactNode }) {
  const [failed, setFailed] = React.useState<string | null>(null);
  const img = React.useRef<HTMLImageElement>(null);
  React.useEffect(() => {
    const el = img.current;
    if (src && el && el.complete && el.naturalWidth === 0) setFailed(src);
  }, [src]);
  if (src && failed !== src) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img ref={img} src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(src)} className={className} />;
  }
  return <>{fallback}</>;
}

/** Retrato do instrutor: a foto, ou a inicial num círculo quando não há imagem. */
export function Portrait({ src, name, className }: { src?: string | null; name: string; className?: string }) {
  const letter = (name.trim()[0] ?? '?').toUpperCase();
  return (
    <div className={cn('relative overflow-hidden rounded-xl bg-surface-2 ring-1 ring-line', className)}>
      <SafeImage
        src={src}
        alt={`Retrato de ${name}`}
        className="absolute inset-0 h-full w-full object-cover object-top"
        fallback={
          <span className="absolute inset-0 grid place-items-center">
            <span aria-hidden="true" className="grid h-14 w-14 place-items-center rounded-full bg-accent-fill font-display text-2xl font-bold text-accent-fill-fg">{letter}</span>
          </span>
        }
      />
    </div>
  );
}

/** Imagem do estúdio (cenário), ou um quadro vazio com aviso. */
export function StudioImage({ src, name, className }: { src?: string | null; name: string; className?: string }) {
  return (
    <div className={cn('relative overflow-hidden rounded-xl bg-surface-2 ring-1 ring-line', className)}>
      <SafeImage
        src={src}
        alt={`Cenário: ${name}`}
        className="absolute inset-0 h-full w-full object-cover"
        fallback={<span className="absolute inset-0 grid place-items-center px-2 text-center text-xs text-fg-faint">Sem imagem do estúdio</span>}
      />
    </div>
  );
}

/** As câmeras do instrutor como miniaturas com rótulo; as que ainda não têm prévia mostram só o rótulo. */
export function CameraThumbs({ cameras }: { cameras: readonly Camera[] }) {
  if (!cameras.length) return null;
  return (
    <ul className="grid grid-cols-3 gap-2" aria-label="Câmeras">
      {sortCameras(cameras).map((c) => {
        const label = cameraLabel(c);
        const pending = (c.status ?? 'ready') !== 'ready';
        return (
          <li key={c.id} className="min-w-0" data-testid={`camera-thumb-${c.id}`}>
            <div className="relative aspect-[3/4] overflow-hidden rounded-lg bg-surface-2 ring-1 ring-line">
              <SafeImage
                src={c.previewUrl}
                alt={`Câmera ${label}`}
                className="absolute inset-0 h-full w-full object-cover object-top"
                fallback={<span className="absolute inset-0 grid place-items-center px-1 text-center text-[11px] text-fg-faint">Sem prévia</span>}
              />
            </div>
            <p className="mt-1 truncate text-center text-xs text-fg-muted">
              {label}
              {pending && <span className="text-paid"> ({c.status})</span>}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** Voz com amostra para ouvir (quando há). */
export function VoiceSample({ name, src, className }: { name: string; src?: string | null; className?: string }) {
  return (
    <div className={cn('space-y-1', className)}>
      <p className="text-sm text-fg-muted">
        Voz: <span className="font-medium text-fg">{name}</span>
      </p>
      {src ? (
        <audio controls preload="none" src={src} className="h-11 w-full" aria-label={`Amostra da voz ${name}`} />
      ) : (
        <p className="text-xs text-fg-faint">Sem amostra ainda.</p>
      )}
    </div>
  );
}

export function RealPersonBadge({ testId }: { testId?: string }) {
  return (
    <Badge tone="brand" {...(testId ? { 'data-testid': testId } : {})}>
      pessoa real
    </Badge>
  );
}

/** Bloco recolhido (fechado por padrão) para o que é técnico. Nada some, só sai da frente. */
export function Details({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <details className="group rounded-lg border border-line" data-testid={testId}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg px-3 text-sm font-medium text-fg-muted hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
        <span className="transition-transform group-open:rotate-90" aria-hidden="true">›</span>
        Detalhes
      </summary>
      <div className="space-y-2 border-t border-line px-3 py-3 text-xs text-fg-muted">{children}</div>
    </details>
  );
}

/** Uma linha rótulo/valor dentro de "Detalhes". */
export function DetailRow({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div>
      <p className="font-medium uppercase tracking-wide text-fg-faint">{label}</p>
      <p className={cn('break-words text-fg-muted', mono && 'font-mono')}>{children}</p>
    </div>
  );
}

/** Peças de um kit, achadas pelas chaves; não falha quando falta algo (o cartão de kit incompleto também usa). */
export interface KitParts {
  presenterName: string;
  role: string;
  realPerson: boolean;
  portraitUrl?: string;
  studioName: string;
  studioUrl?: string;
  cameras: Camera[];
  voiceName?: string;
  voiceUrl?: string;
  brandingName?: string;
  directionName?: string;
  knowledgeNames: string[];
  learnerNames: string[];
}

export function kitParts(item: LibraryItem, byKey: Map<string, LibraryItem>): KitParts {
  const d = item.data as Partial<TemplateDataByKind['kit']>;
  const pick = <K extends LibraryItem['kind']>(key: string | undefined, kind: K): LibraryItem | undefined => {
    const t = key ? byKey.get(key) : undefined;
    return t?.kind === kind ? t : undefined;
  };
  const presenterItem = pick(d.presenterKey, 'presenter');
  const presenter = presenterItem?.data as TemplateDataByKind['presenter'] | undefined;
  const studioItem = pick(d.studioKey, 'studio');
  const voiceItem = pick(d.voiceKey ?? presenter?.voiceKey, 'voice');
  const voice = voiceItem?.data as TemplateDataByKind['voice'] | undefined;
  const cameras = presenter?.cameraKits?.find((k) => k.studioKey === d.studioKey)?.cameras ?? [];
  const mainCam = cameras.find((c) => c.zone === 'center' && c.previewUrl) ?? cameras.find((c) => c.previewUrl);
  const names = (keys: string[] | undefined, kind: LibraryItem['kind']) => (keys ?? []).map((k) => pick(k, kind)?.name ?? k);
  const voiceName = voice?.voiceName || presenter?.voice?.voiceName || presenter?.voice?.voiceId;
  const voiceUrl = voiceItem?.previewUrl ?? voice?.sampleUrl;
  return {
    presenterName: presenter?.name ?? d.presenterKey ?? item.name,
    role: presenter?.role ?? '',
    realPerson: !!presenter?.realPerson,
    ...((presenterItem?.previewUrl ?? presenter?.previewUrl ?? mainCam?.previewUrl) ? { portraitUrl: (presenterItem?.previewUrl ?? presenter?.previewUrl ?? mainCam?.previewUrl)! } : {}),
    studioName: studioItem?.name ?? d.studioKey ?? '',
    ...(studioItem?.previewUrl ? { studioUrl: studioItem.previewUrl } : {}),
    cameras,
    ...(voiceName ? { voiceName } : {}),
    ...(voiceUrl ? { voiceUrl } : {}),
    ...(pick(d.brandingKey, 'branding') ? { brandingName: pick(d.brandingKey, 'branding')!.name } : {}),
    ...(pick(d.directionKey, 'direction') ? { directionName: pick(d.directionKey, 'direction')!.name } : {}),
    knowledgeNames: names(d.knowledgeKeys, 'knowledge'),
    learnerNames: (d.learnerKeys ?? []).map((k) => {
      const t = pick(k, 'learner');
      return t ? (t.data as TemplateDataByKind['learner']).name : k;
    }),
  };
}

/** Conteúdo de um cartão de kit: quem apresenta, onde, a voz, as câmeras e os detalhes recolhidos. */
export function KitCardBody({ item, parts, error }: { item: LibraryItem; parts: KitParts; error?: string }) {
  return (
    <div className="space-y-4">
      <div className="flex h-40 gap-2 sm:h-44">
        <Portrait src={parts.portraitUrl} name={parts.presenterName} className="aspect-[3/4] h-full shrink-0" />
        <StudioImage src={parts.studioUrl} name={parts.studioName || item.name} className="h-full min-w-0 flex-1" />
      </div>
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="break-words font-display text-lg font-semibold leading-tight">{parts.presenterName}</h2>
          {parts.realPerson && <RealPersonBadge testId={`kit-real-${item.key}`} />}
        </div>
        {parts.role && <p className="text-sm text-fg-muted">{parts.role}</p>}
        {parts.studioName && <p className="break-words text-sm text-fg-muted">Estúdio: {parts.studioName}</p>}
        <p className="text-xs text-fg-faint">{item.name}</p>
      </div>
      {error && <p className="rounded-lg border border-paid/30 bg-paid-soft px-3 py-2 text-sm text-fg">Incompleto: {error}</p>}
      {parts.voiceName && <VoiceSample name={parts.voiceName} src={parts.voiceUrl} />}
      <CameraThumbs cameras={parts.cameras} />
      <Details testId={`kit-details-${item.key}`}>
        <DetailRow label="Chave do kit" mono>{item.key}</DetailRow>
        {item.description && <DetailRow label="Descrição">{item.description}</DetailRow>}
        {parts.cameras.length > 0 && (
          <DetailRow label="Câmeras" mono>
            {parts.cameras.map((c) => `${c.id}${c.zone ? ` (${cameraLabel(c)})` : ''}`).join(', ')}
          </DetailRow>
        )}
        {parts.brandingName && <DetailRow label="Marca">{parts.brandingName}</DetailRow>}
        {parts.directionName && <DetailRow label="Direção">{parts.directionName}</DetailRow>}
        {parts.knowledgeNames.length > 0 && <DetailRow label="Regras">{parts.knowledgeNames.join(', ')}</DetailRow>}
        {parts.learnerNames.length > 0 && <DetailRow label="Alunos de teste">{parts.learnerNames.join(', ')}</DetailRow>}
      </Details>
    </div>
  );
}
