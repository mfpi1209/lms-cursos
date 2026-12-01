import { describe, expect, it } from 'vitest';
import { applyKitToDocument, emptyCourseDocument } from '@lms/course-schema';
import { captureCardNote, capturesWithoutKit, isDemoLook, isKitSelected, libraryKitCards, resolveKitLocal, type CaptureLite, type LibraryItem } from './kit-cards';

const item = (kind: LibraryItem['kind'], key: string, name: string, data: Record<string, unknown>, previewUrl: string | null = null): LibraryItem => ({ id: `tpl_${key}`, kind, key, name, description: '', data, previewUrl, updatedAt: '2026-01-01T00:00:00Z' });

const studio = item('studio', 'recepcao', 'Recepção', { mode: 'composite', sceneryPrompt: 'reception', zones: [], framingNotes: '' }, '/api/assets/a_studio');
const presenter = (key: string, name: string, lookId: string, extra: Record<string, unknown> = {}) =>
  item('presenter', key, name, {
    name,
    role: 'Sua orientadora',
    pronoun: 'she',
    voice: { provider: 'elevenlabs', voiceId: `v_${key}`, voiceName: `Voz de ${name}` },
    cameraKits: [{ studioKey: 'recepcao', cameras: [{ id: 'cam_principal', name: 'Principal', lookId, previewUrl: `https://x/${lookId}.webp` }] }],
    castDetails: 'Conduz as falas.',
    ...extra,
  });
const kit = (key: string, presenterKey: string) => item('kit', key, `Recepção · ${presenterKey}`, { studioKey: 'recepcao', presenterKey, knowledgeKeys: [], learnerKeys: [] });

const marina = presenter('instrutor-marina', 'Marina', 'look_marina');
const ana = presenter('instrutor-ana', 'Ana', 'sim_look_ana', { realPerson: { captureId: 'pcap_ana' } });
const library: LibraryItem[] = [studio, marina, ana, kit('recepcao-marina', 'instrutor-marina'), kit('recepcao-ana', 'instrutor-ana')];

describe('kits da biblioteca no assistente', () => {
  it('monta o kit no navegador e aponta peça que falta', () => {
    const byKey = new Map(library.map((t) => [t.key, t]));
    expect(resolveKitLocal(library[3]!, byKey).resolved?.presenter.data.name).toBe('Marina');
    const broken = kit('quebrado', 'instrutor-inexistente');
    expect(resolveKitLocal(broken, byKey).error).toMatch(/falta "instrutor-inexistente"/);
  });

  it('cartão pronto: nome, papel, estúdio, voz, prévia da câmera principal e avatar do kit', () => {
    const [m] = libraryKitCards(library, false);
    expect(m).toMatchObject({ key: 'recepcao-marina', presenterName: 'Marina', role: 'Sua orientadora', studioName: 'Recepção', voiceName: 'Voz de Marina', previewUrl: 'https://x/look_marina.webp', status: 'ready', avatarId: 'look_marina' });
    expect(m!.resolved).toBeDefined();
    expect(m!.realPersonCaptureId).toBeUndefined();
  });

  it('câmeras "sim_" com o servidor em modo real: demonstração, sem kit para aplicar, com link para gerar de verdade', () => {
    const a = libraryKitCards(library, false).find((c) => c.key === 'recepcao-ana')!;
    expect(a.status).toBe('demo');
    expect(a.resolved).toBeUndefined();
    expect(a.realPersonCaptureId).toBe('pcap_ana');
    expect(a.realPersonPath).toBe('/estudio/modelos/apresentadores/pcap_ana');
  });

  it('em modo de demonstração (ou ainda sem saber o modo) o avatar "sim_" pode ser aplicado', () => {
    expect(libraryKitCards(library, true).find((c) => c.key === 'recepcao-ana')!.status).toBe('ready');
    expect(libraryKitCards(library, null).find((c) => c.key === 'recepcao-ana')!.status).toBe('ready');
  });

  it('kit incompleto (câmera ainda gerando) não aplica e diz por quê', () => {
    const gen = presenter('instrutor-gen', 'Bia', 'look_bia');
    (gen.data.cameraKits as Array<{ cameras: Array<Record<string, unknown>> }>)[0]!.cameras[0]!.status = 'generating';
    const [c] = libraryKitCards([studio, gen, kit('recepcao-bia', 'instrutor-gen')], false);
    expect(c!.status).toBe('incomplete');
    expect(c!.error).toMatch(/não estão prontas/);
    expect(c!.resolved).toBeUndefined();
  });

  it('isDemoLook só para looks "sim_"', () => {
    expect(isDemoLook('sim_avatar_ana')).toBe(true);
    expect(isDemoLook('look_ana')).toBe(false);
    expect(isDemoLook(undefined)).toBe(false);
  });

  it('kit aplicado aparece selecionado: o avatar do rascunho é o do kit', () => {
    const card = libraryKitCards(library, false)[0]!;
    const doc = emptyCourseDocument('Curso');
    expect(isKitSelected(card, doc.presentation)).toBe(false);
    const applied = applyKitToDocument(doc, card.resolved!).document;
    expect(applied.presentation.avatarId).toBe('look_marina');
    expect(applied.presentation.voiceId).toBe('v_instrutor-marina');
    expect(applied.branding.presenterName).toBe('Marina');
    expect(isKitSelected(card, applied.presentation)).toBe(true);
    expect(isKitSelected({ avatarId: undefined }, { avatarId: undefined })).toBe(false);
  });

  it('apresentadores reais sem kit: só os que nenhum kit usa', () => {
    const caps: CaptureLite[] = [
      { id: 'pcap_ana', name: 'Ana', status: 'ready', hasGeneration: true, simulated: true },
      { id: 'pcap_joao', name: 'João', status: 'awaiting_generation', hasGeneration: false, simulated: false },
      { id: 'pcap_lia', name: 'Lia', status: 'generating', hasGeneration: true, simulated: false },
    ];
    expect(capturesWithoutKit(caps, library).map((c) => c.id)).toEqual(['pcap_joao', 'pcap_lia']);
    expect(captureCardNote(caps[1]!)).toBe('falta gerar o avatar e a voz');
    expect(captureCardNote(caps[2]!)).toBe('gerando o avatar e a voz');
  });
});
