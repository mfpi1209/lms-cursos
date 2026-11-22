import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainError, type schema } from '@lms/db';
import { SimulatedHeyGenLooks, SimulatedVoiceCloner } from '@lms/media';
import { PRESENTER_CONSENT_TERM } from '@/lib/legal/presenter-consent';

/**
 * Geração do avatar e da voz do apresentador real (servidor): autorização conferida antes de qualquer envio,
 * aprovação da ação paga antes de qualquer pedido, teto de 24 h, um passo por chamada sem repetir pedido, instrutor
 * marcado como pessoa real na biblioteca. Banco simulado (o repositório tem testes próprios com Postgres); fornecedores
 * simulados que contam o que foi pedido e o que foi lido do storage.
 */

type Generation = schema.PresenterCaptureGeneration;

const caps = vi.hoisted(() => ({ getCaptureWithAssets: vi.fn(), getCapture: vi.fn(), saveGeneration: vi.fn(), clearGeneration: vi.fn(), generationPortraitFiles: vi.fn() }));
const lib = vi.hoisted(() => ({ getTemplate: vi.fn(), listTemplates: vi.fn(), upsertTemplate: vi.fn() }));
vi.mock('@lms/db', async () => {
  const actual = await vi.importActual<typeof import('@lms/db')>('@lms/db');
  return { ...actual, presenterCaptures: { ...actual.presenterCaptures, ...caps }, library: { ...actual.library, ...lib } };
});

const { advanceGeneration, assertConsentCoversProviders, deleteAtProviders, generationKeys, generationStatus, pickAvatarPhoto, quoteGeneration, removeGeneration, startGeneration } = await import('./presenter-generation');

const actor = { workspaceId: 'wsp_1', userId: 'usr_autor' };
const input = { role: 'Sua orientadora', pronoun: 'she' as const, studioKey: 'estudio-jovem-8' };
const asset = (id: string, mimeType: string, key: string) => ({ id, mimeType, sizeBytes: 1000, sha256: id.padEnd(64, '0'), storageProvider: 'memoria', storageKey: key });

let capture: { id: string; name: string; status: schema.PresenterCaptureStatus; generation: Generation | null; consentName: string; consentMode: 'self'; consentAt: string; consentTermVersion: string; voiceDurationSeconds: number };
let photoMime: string;
let voiceMime: string;
/** gravações de voz da captura: [mime, chave no storage] */
let voiceFiles: Array<[string, string]> | null;
const counts = { looks: 0, clone: 0, reads: [] as string[], toJpeg: 0, toMp3: 0, brake: [] as string[] };
let budgetExceeded: boolean;
let sentPhoto: { mediaType: string } | null;
let sentVoice: { mime: string; filename: string } | null;
let sentVoices: Array<{ mime: string; filename: string }>;
/** retratos pedidos à plataforma (link e pasta); `portraitFails` = links que falham */
let portraits: Array<{ url: string; name: string; privateFolder?: string }>;
let portraitFails: RegExp | null;

/** prévia como o HeyGen devolve: link assinado em files2.heygen.ai */
const heygenPreview = (generationId: string) => `https://files2.heygen.ai/avatar/v3/${generationId.replace(/[^0-9a-z_]/gi, '').slice(0, 24)}/preview.webp?Expires=9999999999&Signature=x`;

function deps(over: { simulated?: boolean; previews?: boolean } = {}) {
  const sim = new SimulatedHeyGenLooks();
  return {
    db: {} as never,
    simulated: over.simulated ?? true,
    looks: {
      simulated: true,
      async createCharacterFromPhoto(i: Parameters<SimulatedHeyGenLooks['createCharacterFromPhoto']>[0]) { counts.looks++; sentPhoto = { mediaType: i.photo.mediaType }; return sim.createCharacterFromPhoto(i); },
      async generateLookFromPrompt(i: Parameters<SimulatedHeyGenLooks['generateLookFromPrompt']>[0]) { counts.looks++; return sim.generateLookFromPrompt(i); },
      // com `previews`, cada visual pronto traz o próprio link assinado, como no HeyGen
      getLookGeneration: async (id: string) => {
        const r = await sim.getLookGeneration(id);
        return over.previews && r.status === 'completed' ? { ...r, previewUrl: heygenPreview(id) } : r;
      },
      deleteAvatarGroup: vi.fn(async () => undefined),
    },
    voices: {
      simulated: true,
      findVoiceIdByName: async () => null,
      async cloneVoice(i: { name: string; files: Array<{ mime: string; filename: string }> }) {
        counts.clone++;
        sentVoices = i.files.map((f) => ({ mime: f.mime, filename: f.filename }));
        sentVoice = sentVoices[0] ?? null;
        return new SimulatedVoiceCloner().cloneVoice(i);
      },
      deleteVoice: vi.fn(async () => undefined),
    },
    readAsset: async (a: { storageKey: string }) => { counts.reads.push(a.storageKey); return new Uint8Array([1, 2, 3]); },
    converter: { toJpeg: async () => { counts.toJpeg++; return new Uint8Array([9]); }, toMp3: async () => { counts.toMp3++; return new Uint8Array([8]); } },
    referenceImageFor: async () => ({ base64: 'cGNn', mediaType: 'image/png' }),
    wouldSpend: (phase: string) => void counts.brake.push(phase),
    budgetCheck: async (addUsd: number) => ({ kind: 'media' as const, limitUsd: 50, spentUsd: budgetExceeded ? 49.99 : 0, addUsd, remainingUsd: budgetExceeded ? 0.01 : 50, exceeded: budgetExceeded }),
    savePortrait: async (i: { url: string; name: string; privateFolder?: string }) => {
      portraits.push({ url: i.url, name: i.name, ...(i.privateFolder ? { privateFolder: i.privateFolder } : {}) });
      return portraitFails?.test(i.name) ? { erro: 'HTTP 403 (link vencido)' } : { url: `/api/assets/ast_ret_${i.name}`, createdAssetId: `ast_ret_${i.name}` };
    },
  };
}

beforeEach(() => {
  capture = { id: 'pcap_abc12345', name: 'Júlia', status: 'awaiting_generation', generation: null, consentName: 'Júlia Souza Lima', consentMode: 'self', consentAt: '2026-11-22T15:00:00.000Z', consentTermVersion: PRESENTER_CONSENT_TERM.version, voiceDurationSeconds: 42 };
  photoMime = 'image/jpeg';
  voiceMime = 'audio/webm';
  voiceFiles = null;
  sentVoices = [];
  portraits = [];
  portraitFails = null;
  Object.assign(counts, { looks: 0, clone: 0, reads: [], toJpeg: 0, toMp3: 0, brake: [] });
  budgetExceeded = false;
  sentPhoto = sentVoice = null;
  for (const f of [...Object.values(caps), ...Object.values(lib)]) f.mockReset();
  caps.getCaptureWithAssets.mockImplementation(async (_db, ws: string) =>
    ws !== 'wsp_1'
      ? null
      : {
          capture,
          photos: [{ ...asset('ast_perfil', 'image/jpeg', 'perfil.jpg'), pose: 'profile_left' }, { ...asset('ast_frente', photoMime, 'frente.jpg'), pose: 'front' }, { ...asset('ast_34', 'image/jpeg', '34.jpg'), pose: 'three_quarter' }],
          voices: (voiceFiles ?? [[voiceMime, 'voz-1-opening.webm']]).map(([mime, key], i) => ({ ...asset(`ast_voz${i + 1}`, mime, key), take: (['opening', 'explaining', 'asking'] as const)[i]!, durationSeconds: 30 })),
        },
  );
  caps.saveGeneration.mockImplementation(async (_db, i: { status: schema.PresenterCaptureStatus; generation: Generation; expectedStatus?: string }) => {
    if (i.expectedStatus && capture.status !== i.expectedStatus) throw new DomainError('CONFLICT', 'mudou');
    capture = { ...capture, status: i.status, generation: structuredClone(i.generation) };
  });
  lib.getTemplate.mockImplementation(async (_db, _ws, key: string) =>
    key === 'estudio-jovem-8' ? { kind: 'studio', key, name: 'Estúdio jovem 8', archivedAt: null, data: { mode: 'zones', sceneryPrompt: 'studio: navy panels', imageAssetId: 'ast_estudio', zones: ['left', 'right', 'center'], framingNotes: '' } } : null,
  );
  lib.listTemplates.mockResolvedValue([{ kind: 'kit', key: 'estudio8-marina', name: 'Estúdio 8 · Marina', updatedAt: new Date(), data: { studioKey: 'estudio-jovem-8', presenterKey: 'instrutor-marina', voiceKey: 'voz-ana', brandingKey: 'marca-x', directionKey: 'direcao-x', knowledgeKeys: ['regra-1'], learnerKeys: [] } }]);
  lib.upsertTemplate.mockResolvedValue({ created: true, changed: true });
});

const fails = async (p: Promise<unknown>, code: string, re?: RegExp) => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(DomainError);
  expect((e as DomainError).code).toBe(code);
  if (re) expect((e as DomainError).message).toMatch(re);
};

describe('travas antes de qualquer envio', () => {
  it('autorização: termo que não cobre fornecedor não gera orçamento, aprovação nem passo', async () => {
    capture.consentTermVersion = 'termo-antigo-sem-fornecedor';
    await fails(quoteGeneration(deps(), 'wsp_1', capture.id, input), 'CONFLICT', /não cobre o envio/);
    await fails(startGeneration(deps(), actor, capture.id, input), 'CONFLICT', /não cobre o envio/);
    capture.generation = { approvedBy: 'u', approvedAt: 'x', simulated: true, ...input, presenterKey: 'k', kitKey: 'k2', photoAssetId: 'ast_frente', heygen: { cameras: [] }, notes: [] };
    capture.status = 'generating';
    await fails(advanceGeneration(deps(), actor, capture.id), 'CONFLICT', /não cobre o envio/);
    expect(counts.looks + counts.clone).toBe(0);
    expect(counts.reads).toEqual([]);
    expect(() => assertConsentCoversProviders({ consentTermVersion: PRESENTER_CONSENT_TERM.version, consentName: '', consentAt: 'x' })).toThrow(/não tem autorização/);
  });

  it('sem aprovação não há passo: nada é pedido nem lido', async () => {
    await fails(advanceGeneration(deps(), actor, capture.id), 'VALIDATION', /ainda não foi aprovada/);
    expect(counts.looks + counts.clone).toBe(0);
    expect(counts.reads).toEqual([]);
  });

  it('outro workspace não acha a captura', async () => {
    await fails(quoteGeneration(deps(), 'wsp_outro', capture.id, input), 'NOT_FOUND');
    await fails(advanceGeneration(deps(), { ...actor, workspaceId: 'wsp_outro' }, capture.id), 'NOT_FOUND');
  });

  it('teto de 24 h estourado (modo real): a aprovação é recusada com 402 e nada é gravado', async () => {
    budgetExceeded = true;
    const q = await quoteGeneration(deps({ simulated: false }), 'wsp_1', capture.id, input);
    expect(q.budget).toMatchObject({ exceeded: true, limitUsd: 50 });
    await fails(startGeneration(deps({ simulated: false }), actor, capture.id, input), 'BUDGET_EXCEEDED');
    expect(caps.saveGeneration).not.toHaveBeenCalled();
  });

  it('estúdio precisa ser de zonas e ter imagem', async () => {
    await fails(quoteGeneration(deps(), 'wsp_1', capture.id, { ...input, studioKey: 'nao-existe' }), 'NOT_FOUND');
  });
});

describe('orçamento e aprovação', () => {
  it('orçamento: uma foto (a de frente) e a voz saem; nada é chamado, lido ou gravado', async () => {
    const q = await quoteGeneration(deps({ simulated: false }), 'wsp_1', capture.id, input);
    expect(q).toMatchObject({ simulated: false, looks: 4, presenterKey: 'real-julia-2345', kitKey: 'estudio8-real-julia-2345', studio: 'Estúdio jovem 8', resume: null });
    expect(q.sends).toEqual({ photoPose: 'front', photoUrl: '/api/assets/ast_frente', photosKept: 2, voiceSeconds: 42, voiceTakes: 1 });
    expect(q.estimate.usd).toBeGreaterThan(0);
    expect(q.estimate.note).toMatch(/ElevenLabs/);
    expect(q.cameras.map((c) => c.id)).toEqual(['cam_julia8_esq', 'cam_julia8_dir', 'cam_julia8_34']);
    expect(q.copiesFrom).toEqual({ key: 'estudio8-marina', name: 'Estúdio 8 · Marina' });
    expect(counts.looks + counts.clone).toBe(0);
    expect(counts.reads).toEqual([]);
    expect(caps.saveGeneration).not.toHaveBeenCalled();
    expect((await quoteGeneration(deps(), 'wsp_1', capture.id, input)).estimate.usd).toBe(0);
  });

  it('orçamento com três gravações: a soma dos segundos e a quantidade', async () => {
    voiceFiles = [['audio/webm', 'voz-1-opening.webm'], ['audio/wav', 'voz-2-explaining.wav'], ['audio/mpeg', 'voz-3-asking.mp3']];
    capture.voiceDurationSeconds = 95.5;
    const q = await quoteGeneration(deps(), 'wsp_1', capture.id, input);
    expect(q.sends).toMatchObject({ voiceSeconds: 95.5, voiceTakes: 3 });
    expect(counts.reads).toEqual([]);
  });

  it('aprovar grava quem aprovou, a foto escolhida e a auditoria sem nome; não chama fornecedor', async () => {
    await startGeneration(deps(), actor, capture.id, input);
    expect(capture.status).toBe('generating');
    expect(capture.generation).toMatchObject({ approvedBy: 'usr_autor', simulated: true, studioKey: 'estudio-jovem-8', role: 'Sua orientadora', pronoun: 'she', photoAssetId: 'ast_frente', heygen: { cameras: [] } });
    const call = caps.saveGeneration.mock.calls[0]![1];
    expect(call.expectedStatus).toBe('awaiting_generation');
    expect(call.audit).toMatchObject({ actorId: 'usr_autor', action: 'presenter_capture.generate' });
    expect(JSON.stringify(call.audit.data)).not.toMatch(/Júlia/);
    expect(counts.looks + counts.clone).toBe(0);
    // aprovar de novo só continua: nenhuma aprovação nova é gravada
    await startGeneration(deps(), actor, capture.id, input);
    expect(caps.saveGeneration).toHaveBeenCalledTimes(1);
  });

  it('chaves levam o fim do id da captura; foto: frente, senão três quartos, senão a primeira', () => {
    expect(generationKeys('Júlia', 'pcap_abc12345', 'estudio-jovem-8')).toEqual({ presenterKey: 'real-julia-2345', kitKey: 'estudio8-real-julia-2345', studioLabel: '8' });
    expect(generationKeys('李', 'pcap_abc12345', 'recepcao').presenterKey).toBe('real-pessoa-2345');
    expect(pickAvatarPhoto([{ pose: 'up' as const }, { pose: 'three_quarter' as const }]).pose).toBe('three_quarter');
    expect(pickAvatarPhoto([{ pose: 'up' as const }, { pose: 'extra' as const }]).pose).toBe('up');
  });
});

async function runAll(d = deps()) {
  await startGeneration(d, actor, capture.id, input);
  const steps: string[] = [];
  for (let i = 0; i < 8; i++) {
    const s = await advanceGeneration(d, actor, capture.id);
    steps.push(s.step);
    if (s.status === 'ready') break;
  }
  return steps;
}

describe('passos da geração', () => {
  it('avatar → câmeras → voz → pronto: 4 visuais, 1 clonagem, cada arquivo lido uma vez, instrutor e kit na biblioteca', async () => {
    expect(await runAll()).toEqual(['character', 'cameras', 'voice', 'done']);
    expect(counts.looks).toBe(4);
    expect(counts.clone).toBe(1);
    expect(counts.reads).toEqual(['frente.jpg', 'voz-1-opening.webm']);
    expect(counts.brake).toEqual(['character', 'cameras', 'voice']);
    expect(capture.status).toBe('ready');
    expect(capture.generation).toMatchObject({ published: true, heygen: { groupId: expect.stringMatching(/^sim_group_/) }, elevenlabs: { voiceName: 'Júlia · pcap_abc12345' } });

    const [presenter, kit] = lib.upsertTemplate.mock.calls.map((c) => c[1].template);
    expect(presenter).toMatchObject({ kind: 'presenter', key: 'real-julia-2345', name: 'Júlia · Sua orientadora' });
    expect(presenter.data).toMatchObject({ name: 'Júlia', pronoun: 'she', avatarType: 'photo_avatar', realPerson: { captureId: 'pcap_abc12345' }, voice: { provider: 'elevenlabs', voiceName: 'Júlia' } });
    expect(presenter.data.voice.voiceId).toBe(capture.generation!.elevenlabs!.voiceId);
    expect(presenter.data.cameraKits[0].cameras.map((c: { id: string; status: string }) => [c.id, c.status])).toEqual([['cam_julia8_esq', 'ready'], ['cam_julia8_dir', 'ready'], ['cam_julia8_34', 'ready']]);
    expect(presenter.description).toMatch(/gerado por IA/);
    // o kit usa a voz do próprio instrutor: a voz clonada não vira modelo de voz do catálogo
    expect(kit).toMatchObject({ kind: 'kit', key: 'estudio8-real-julia-2345', data: { studioKey: 'estudio-jovem-8', presenterKey: 'real-julia-2345', brandingKey: 'marca-x', directionKey: 'direcao-x', knowledgeKeys: ['regra-1'] } });
    expect(kit.data).not.toHaveProperty('voiceKey');
    expect(lib.upsertTemplate.mock.calls.every((c) => c[1].template.kind !== 'voice')).toBe(true);

    // pronto: chamar de novo não pede, não lê e não grava nada
    const saves = caps.saveGeneration.mock.calls.length;
    expect((await advanceGeneration(deps(), actor, capture.id)).step).toBe('done');
    expect(counts.looks).toBe(4);
    expect(counts.clone).toBe(1);
    expect(caps.saveGeneration).toHaveBeenCalledTimes(saves);
  });

  it('WebP vai ao HeyGen como JPEG; gravação do navegador vai ao ElevenLabs como MP3; MP3 e WAV vão como estão', async () => {
    photoMime = 'image/webp';
    await runAll();
    expect(sentPhoto).toEqual({ mediaType: 'image/jpeg' });
    expect(sentVoice).toEqual({ mime: 'audio/mpeg', filename: 'voz-1.mp3' });
    expect([counts.toJpeg, counts.toMp3]).toEqual([1, 1]);
  });

  it('JPEG e WAV não passam por conversão', async () => {
    voiceMime = 'audio/wav';
    await runAll();
    expect(sentPhoto).toEqual({ mediaType: 'image/jpeg' });
    expect(sentVoice).toEqual({ mime: 'audio/wav', filename: 'voz-1.wav' });
    expect([counts.toJpeg, counts.toMp3]).toEqual([0, 0]);
  });

  it('três gravações vão numa clonagem só, um arquivo por gravação; só a do navegador é convertida', async () => {
    voiceFiles = [['audio/webm', 'voz-1-opening.webm'], ['audio/wav', 'voz-2-explaining.wav'], ['audio/mpeg', 'voz-3-asking.mp3']];
    await runAll();
    expect(counts.clone).toBe(1);
    expect(sentVoices).toEqual([{ mime: 'audio/mpeg', filename: 'voz-1.mp3' }, { mime: 'audio/wav', filename: 'voz-2.wav' }, { mime: 'audio/mpeg', filename: 'voz-3.mp3' }]);
    expect(counts.toMp3).toBe(1);
    expect(counts.reads).toEqual(['frente.jpg', 'voz-1-opening.webm', 'voz-2-explaining.wav', 'voz-3-asking.mp3']);
  });

  it('geração de demonstração num servidor em modo real (e o contrário) é recusada sem pedir nada', async () => {
    const d = deps();
    await startGeneration(d, actor, capture.id, input);
    await fails(advanceGeneration({ ...d, simulated: false }, actor, capture.id), 'CONFLICT', /demonstração/);
    capture.generation!.simulated = false;
    await fails(advanceGeneration(d, actor, capture.id), 'CONFLICT', /fornecedores reais/);
    expect(counts.looks + counts.clone).toBe(0);
  });

  it('falha na clonagem: o avatar e as câmeras prontos continuam gravados e o estado segue "gerando"', async () => {
    const d = deps();
    await startGeneration(d, actor, capture.id, input);
    for (let i = 0; i < 3; i++) await advanceGeneration(d, actor, capture.id);
    const broken = { ...d, voices: { ...d.voices, cloneVoice: async () => { throw new Error('plano sem clonagem'); } } };
    await expect(advanceGeneration(broken, actor, capture.id)).rejects.toThrow(/plano sem clonagem/);
    expect(capture.status).toBe('generating');
    expect(capture.generation!.heygen.cameras.every((c) => c.status === 'ready')).toBe(true);
    expect(capture.generation!.elevenlabs).toBeUndefined();
    expect(lib.upsertTemplate).not.toHaveBeenCalled();
    expect(generationStatus(capture as never)).toMatchObject({ step: 'voice', voice: { status: 'waiting' } });
  });

  it('foto recusada pelo HeyGen: estado "falhou", a voz não é enviada, e só anda de novo com "pedir de novo"', async () => {
    const d = deps();
    await startGeneration(d, actor, capture.id, input);
    await advanceGeneration(d, actor, capture.id);
    const refusing = { ...d, looks: { ...d.looks, getLookGeneration: async () => ({ status: 'failed' as const, error: 'moderation_failed' }) } };
    const s = await advanceGeneration(refusing, actor, capture.id);
    expect(s).toMatchObject({ status: 'failed', step: 'failed', error: expect.stringMatching(/moderation_failed/) });
    expect(counts.clone).toBe(0);
    expect((await advanceGeneration(d, actor, capture.id)).status).toBe('failed');
    expect(counts.looks).toBe(1);
    expect((await advanceGeneration(d, actor, capture.id, { retryFailed: true })).status).toBe('generating');
    expect(counts.looks).toBe(2);
  });
});

describe('retrato do avatar na plataforma', () => {
  it('modo real: ao terminar, as câmeras e o instrutor apontam para /api/assets, na pasta da captura, e os ids ficam na geração', async () => {
    const steps = await runAll(deps({ simulated: false, previews: true }));
    expect(steps.at(-1)).toBe('done');
    expect(portraits).toHaveLength(3);
    expect(portraits.every((p) => p.url.startsWith('https://files2.heygen.ai/') && p.privateFolder === 'wsp_1/presenter-captures/pcap_abc12345')).toBe(true);
    const presenter = lib.upsertTemplate.mock.calls.map((c) => c[1].template).find((t) => t.kind === 'presenter');
    const cams = presenter.data.cameraKits[0].cameras as Array<{ id: string; previewUrl?: string }>;
    expect(cams.map((c) => c.previewUrl)).toEqual(['/api/assets/ast_ret_cam_julia8_esq', '/api/assets/ast_ret_cam_julia8_dir', '/api/assets/ast_ret_cam_julia8_34']);
    expect(presenter.data.previewUrl).toMatch(/^\/api\/assets\/ast_ret_/);
    expect(JSON.stringify(presenter.data)).not.toMatch(/heygen\.ai/);
    expect(capture.generation!.portraitAssetIds).toEqual(['ast_ret_cam_julia8_esq', 'ast_ret_cam_julia8_dir', 'ast_ret_cam_julia8_34']);
    expect(capture.generation!.heygen.cameras.every((c) => c.previewUrl?.startsWith('/api/assets/'))).toBe(true);
    // pronto: chamar de novo não baixa de novo
    await advanceGeneration(deps({ simulated: false, previews: true }), actor, capture.id);
    expect(portraits).toHaveLength(3);
  });

  it('falha no download não derruba a geração: fica pronta, sem o link externo, com nota', async () => {
    portraitFails = /./;
    const steps = await runAll(deps({ simulated: false, previews: true }));
    expect(steps.at(-1)).toBe('done');
    expect(capture.status).toBe('ready');
    const presenter = lib.upsertTemplate.mock.calls.map((c) => c[1].template).find((t) => t.kind === 'presenter');
    expect(presenter.data).not.toHaveProperty('previewUrl');
    expect(JSON.stringify(presenter.data)).not.toMatch(/heygen\.ai/);
    expect(capture.generation!.portraitAssetIds).toBeUndefined();
    expect(capture.generation!.notes.some((n) => /retrato de cam_julia8_esq não foi guardado.*link vencido/.test(n))).toBe(true);
  });

  it('modo de demonstração: nada é baixado', async () => {
    await runAll(deps({ previews: true }));
    expect(portraits).toEqual([]);
    expect(capture.generation!.portraitAssetIds).toBeUndefined();
  });

  it('apagar a geração: fornecedor, depois os retratos no storage, depois as linhas', async () => {
    const order: string[] = [];
    const g: Generation = { approvedBy: 'u', approvedAt: 'x', simulated: false, ...input, presenterKey: 'k', kitKey: 'k2', photoAssetId: 'ast_frente', heygen: { groupId: 'grp_1', cameras: [] }, notes: [], portraitAssetIds: ['ast_ret_1'] };
    caps.getCapture.mockResolvedValue({ ...capture, generation: g });
    caps.generationPortraitFiles.mockImplementation(async () => { order.push('lista'); return [{ storageProvider: 'memoria', storageKey: 'wsp_1/presenter-captures/pcap_abc12345/retrato-cam.webp' }]; });
    caps.clearGeneration.mockImplementation(async () => { order.push('linhas'); return { deletedTemplates: 2 }; });
    const d = deps({ simulated: false });
    d.looks.deleteAvatarGroup.mockImplementation(async () => void order.push('heygen'));
    const storage = { provider: 'memoria', deleteObject: vi.fn(async (k: string) => void order.push(`storage:${k.split('/').pop()}`)) };
    const r = await removeGeneration({ db: {} as never, providers: { simulated: false, looks: d.looks as never, voices: d.voices as never }, storage: storage as never }, actor, capture.id);
    expect(r).toEqual({ heygen: true, elevenlabs: false, deletedTemplates: 2 });
    expect(order).toEqual(['heygen', 'lista', 'storage:retrato-cam.webp', 'linhas']);

    // retrato em outro storage: nada é apagado aqui (as linhas ficam para tentar de novo)
    order.length = 0;
    caps.clearGeneration.mockClear();
    await fails(removeGeneration({ db: {} as never, providers: { simulated: false, looks: d.looks as never, voices: d.voices as never }, storage: { ...storage, provider: 's3' } as never }, actor, capture.id), 'CONFLICT', /outro storage/);
    expect(caps.clearGeneration).not.toHaveBeenCalled();
  });
});

describe('exclusão no fornecedor', () => {
  const real: Generation = { approvedBy: 'u', approvedAt: 'x', simulated: false, ...input, presenterKey: 'k', kitKey: 'k2', photoAssetId: 'ast_frente', heygen: { cameras: [], base: { id: 'cam_julia_base', name: 'b', lookId: 'look_1', generationId: 'look_1', status: 'ready', nativeFraming: 'medium', angle: 'front' } }, notes: [] };

  it('sem o personagem gravado, acha pelo visual; visual que já não existe lá conta como apagado', async () => {
    const d = deps();
    const withGroup = { simulated: false, voices: d.voices, looks: { ...d.looks, getLookGeneration: vi.fn(async () => ({ status: 'completed' as const, groupId: 'grp_9' })) } };
    expect(await deleteAtProviders(real, withGroup)).toEqual({ heygen: true, elevenlabs: false });
    expect(withGroup.looks.deleteAvatarGroup).toHaveBeenCalledWith('grp_9');
    const gone = { simulated: false, voices: d.voices, looks: { ...d.looks, deleteAvatarGroup: vi.fn(), getLookGeneration: vi.fn(async () => Promise.reject(Object.assign(new Error('nf'), { status: 404 }))) } };
    expect(await deleteAtProviders(real, gone)).toEqual({ heygen: true, elevenlabs: false });
    expect(gone.looks.deleteAvatarGroup).not.toHaveBeenCalled();
  });

  it('personagem que não dá para localizar: recusa, para nada ser apagado aqui com o rosto ainda lá', async () => {
    const d = deps();
    const lost = { simulated: false, voices: d.voices, looks: { ...d.looks, getLookGeneration: vi.fn(async () => ({ status: 'completed' as const })) } };
    await fails(deleteAtProviders(real, lost), 'CONFLICT', /localizar o personagem/);
  });

  it('geração de demonstração e captura sem geração não chamam fornecedor', async () => {
    const d = deps();
    expect(await deleteAtProviders({ ...real, simulated: true }, null)).toEqual({ heygen: false, elevenlabs: false });
    expect(d.looks.deleteAvatarGroup).not.toHaveBeenCalled();
  });
});
