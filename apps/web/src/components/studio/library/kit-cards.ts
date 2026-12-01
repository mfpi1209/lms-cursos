import { KitError, presentationFromKit, type Presentation, type ResolvedKit, type TemplateDataByKind, type TemplateKind } from '@lms/course-schema';
import { realPresenterPath } from './sections';

/**
 * Kits da biblioteca no navegador: montar o kit a partir da lista de modelos e decidir o estado do cartão
 * (pronto, avatar de demonstração, incompleto). Puro: sem React, sem rede.
 */

/** Modelo da biblioteca como chega de `GET /api/library`. */
export interface LibraryItem {
  id: string;
  kind: TemplateKind;
  key: string;
  name: string;
  description: string;
  data: Record<string, unknown>;
  previewUrl: string | null;
  updatedAt: string;
}

type Piece<K extends TemplateKind> = { key: string; name: string; data: TemplateDataByKind[K] };

/** Kit montado no navegador a partir da lista (mesma função pura do servidor). */
export function resolveKitLocal(kit: LibraryItem, byKey: Map<string, LibraryItem>): { resolved?: ResolvedKit; error?: string } {
  const d = kit.data as TemplateDataByKind['kit'];
  const get = <K extends TemplateKind>(key: string | undefined, kind: K): Piece<K> | undefined => {
    if (!key) return undefined;
    const t = byKey.get(key);
    if (!t || t.kind !== kind) throw new KitError(`falta "${key}" na biblioteca`);
    return { key: t.key, name: t.name, data: t.data as TemplateDataByKind[K] };
  };
  try {
    const resolved: ResolvedKit = {
      kit: { key: kit.key, name: kit.name, data: d },
      studio: get(d.studioKey, 'studio')!,
      presenter: get(d.presenterKey, 'presenter')!,
      voice: get(d.voiceKey, 'voice'),
      branding: get(d.brandingKey, 'branding'),
      direction: get(d.directionKey, 'direction'),
      knowledge: (d.knowledgeKeys ?? []).map((k) => get(k, 'knowledge')!),
      learners: (d.learnerKeys ?? []).map((k) => get(k, 'learner')!),
    };
    presentationFromKit(resolved);
    return { resolved };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

/** Look gerado em modo de demonstração (não existe no provedor real). */
export const isDemoLook = (lookId?: string | null): boolean => !!lookId && lookId.startsWith('sim_');

export type KitCardStatus = 'ready' | 'demo' | 'incomplete';

/** Um cartão de "Da sua biblioteca": um kit (instrutor + estúdio + voz). */
export interface KitCard {
  key: string;
  kitName: string;
  presenterName: string;
  role: string;
  studioName: string;
  voiceName?: string;
  previewUrl?: string;
  /** instrutor é uma pessoa real (captura `pcap_…`) */
  realPersonCaptureId?: string;
  /** página para gerar de verdade (pessoa real em demonstração) */
  realPersonPath?: string;
  status: KitCardStatus;
  /** por que não dá para aplicar (incompleto) */
  error?: string;
  /** avatar que o kit põe no curso (para marcar o kit aplicado) */
  avatarId?: string;
  /** kit montado; só quando `status === 'ready'` */
  resolved?: ResolvedKit;
}

/**
 * Cartões dos kits da biblioteca. `simulation` vem de `/api/media/capabilities`: com o servidor em modo REAL
 * (`false`), um instrutor com câmeras `sim_…` não grava vídeo e o cartão fica em "demonstração" (não aplica).
 * `null` = ainda não se sabe; nada é bloqueado por isso (o servidor confere de novo ao produzir).
 */
export function libraryKitCards(templates: readonly LibraryItem[], simulation: boolean | null): KitCard[] {
  const byKey = new Map(templates.map((t) => [t.key, t]));
  return templates
    .filter((t) => t.kind === 'kit')
    .map((kit): KitCard => {
      const d = kit.data as Partial<TemplateDataByKind['kit']>;
      const presenterItem = d.presenterKey ? byKey.get(d.presenterKey) : undefined;
      const presenter = presenterItem?.kind === 'presenter' ? (presenterItem.data as TemplateDataByKind['presenter']) : undefined;
      const studioItem = d.studioKey ? byKey.get(d.studioKey) : undefined;
      const voiceItem = d.voiceKey ? byKey.get(d.voiceKey) : undefined;
      const cameras = presenter?.cameraKits?.find((k) => k.studioKey === d.studioKey)?.cameras ?? [];
      const captureId = presenter?.realPerson?.captureId;
      const { resolved, error } = resolveKitLocal(kit, byKey);
      const main = resolved ? safeMain(resolved) : undefined;
      const voiceName = (voiceItem?.kind === 'voice' ? (voiceItem.data as TemplateDataByKind['voice']).voiceName : undefined) || presenter?.voice?.voiceName || undefined;
      const demo = simulation === false && cameras.some((c) => isDemoLook(c.lookId));
      const status: KitCardStatus = demo ? 'demo' : resolved ? 'ready' : 'incomplete';
      return {
        key: kit.key,
        kitName: kit.name,
        presenterName: presenter?.name ?? d.presenterKey ?? kit.name,
        role: presenter?.role ?? '',
        studioName: studioItem?.name ?? d.studioKey ?? '',
        ...(voiceName ? { voiceName } : {}),
        ...pick('previewUrl', main?.avatarPreviewUrl ?? presenterItem?.previewUrl ?? presenter?.previewUrl ?? kit.previewUrl ?? studioItem?.previewUrl ?? undefined),
        ...(captureId ? { realPersonCaptureId: captureId, realPersonPath: realPresenterPath(captureId) } : {}),
        status,
        ...(status === 'incomplete' && error ? { error } : {}),
        ...pick('avatarId', main?.avatarId),
        ...(status === 'ready' ? { resolved } : {}),
      };
    });
}

function safeMain(resolved: ResolvedKit): Presentation | undefined {
  try {
    return presentationFromKit(resolved);
  } catch {
    return undefined;
  }
}

const pick = <K extends string>(k: K, v: string | null | undefined): { [P in K]?: string } => (v ? ({ [k]: v } as { [P in K]?: string }) : {});

/** O kit aplicado no curso: o avatar do rascunho é o do kit. */
export const isKitSelected = (card: Pick<KitCard, 'avatarId'>, presentation: Pick<Presentation, 'avatarId'>): boolean =>
  !!card.avatarId && card.avatarId === presentation.avatarId;

/** Captura de apresentador real como chega de `GET /api/library/presenter-captures` (só os campos usados aqui). */
export interface CaptureLite {
  id: string;
  name: string;
  status: 'awaiting_generation' | 'generating' | 'ready' | 'failed';
  hasGeneration: boolean;
  simulated: boolean;
}

/** Apresentadores reais que ainda não estão em nenhum kit da biblioteca (falta gerar o avatar e a voz, ou montar o kit). */
export function capturesWithoutKit(captures: readonly CaptureLite[], templates: readonly LibraryItem[]): CaptureLite[] {
  const byKey = new Map(templates.map((t) => [t.key, t]));
  const inKit = new Set<string>();
  for (const t of templates) {
    if (t.kind !== 'kit') continue;
    const presenterKey = (t.data as Partial<TemplateDataByKind['kit']>).presenterKey;
    const p = presenterKey ? byKey.get(presenterKey) : undefined;
    const captureId = p?.kind === 'presenter' ? (p.data as Partial<TemplateDataByKind['presenter']>).realPerson?.captureId : undefined;
    if (captureId) inKit.add(captureId);
  }
  return captures.filter((c) => !inKit.has(c.id));
}

/** O que falta para um apresentador real sem kit (texto curto do cartão). */
export function captureCardNote(c: Pick<CaptureLite, 'status'>): string {
  return c.status === 'generating' ? 'gerando o avatar e a voz' : 'falta gerar o avatar e a voz';
}
