import { describe, expect, it } from 'vitest';
import { podcastScriptHash, type CourseDocument, type PodcastLine } from '@lms/course-schema';
import {
  PodcastVideoChoiceSchema,
  podcastVideoEditInput,
  podcastVideoJobParts,
  podcastVideoPlan,
  podcastVideoQuoteFromPlan,
  podcastVideoRequiresAiNotice,
  podcastVideoScriptSummary,
  podcastVideoSeedFromHash,
  presenterOptionsFromTemplates,
  realPresenterConsentProblem,
  suggestPodcastVideoPair,
  type TemplateRowLike,
} from './podcast-video';

/* Testes puros (sem banco, sem fornecedor): opções de apresentador, aviso de IA, plano e validações da dupla. */

const cam = (id: string, lookId: string, extra: Record<string, unknown> = {}) => ({ id, name: id === 'c' ? 'Close' : id, lookId, ...extra });

function presenter(key: string, data: Record<string, unknown>, extra: Partial<TemplateRowLike> = {}): TemplateRowLike {
  return {
    kind: 'presenter',
    key,
    name: String(data.name ?? key),
    data: { role: 'Instrutora', pronoun: 'she', voice: { provider: 'elevenlabs', voiceId: `v-${key}`, voiceName: `Voz ${key}` }, cameraKits: [], ...data },
    ...extra,
  };
}

const ROWS: TemplateRowLike[] = [
  { kind: 'studio', key: 'estudio-mesa', name: 'Estúdio Mesa', data: {} },
  presenter('marina', { name: 'Marina', baseLookId: 'look-base-m', cameraKits: [{ studioKey: 'estudio-mesa', cameras: [cam('c', 'look-close-m'), cam('l', 'look-base-m'), cam('g', 'look-gen', { status: 'generating' })] }] }, { previewAssetId: 'ast_1' }),
  presenter('teo', { name: 'Téo', pronoun: 'he', cameraKits: [{ studioKey: 'estudio-mesa', cameras: [cam('c', 'look-close-t', { previewUrl: 'https://x/t.png' })] }] }),
  presenter('ana-real', { name: 'Ana', baseLookId: 'look-ana', realPerson: { captureId: 'pcap_1' } }),
  presenter('heygen-voz', { name: 'Hugo', baseLookId: 'look-h', voice: { provider: 'heygen', voiceId: 'hv1' } }),
  presenter('simulada', { name: 'Sim', baseLookId: 'look-s', voice: { provider: 'elevenlabs', voiceId: 'sim_voice_ana' } }),
  presenter('sem-visual', { name: 'Nina' }),
  presenter('criando', { name: 'Caio', baseLookId: 'look-c', creation: { status: 'generating', studioKey: 'estudio-mesa', description: 'x', approvedBy: 'u', approvedAt: '2026-11-22' } }),
  presenter('arquivado', { name: 'Velho', baseLookId: 'look-v' }, { archivedAt: new Date() }),
  presenter('mesma-voz', { name: 'Clone', baseLookId: 'look-clone', voice: { provider: 'elevenlabs', voiceId: 'v-marina' } }),
];

const OPTIONS = presenterOptionsFromTemplates(ROWS);
const byKey = (k: string) => OPTIONS.find((o) => o.key === k)!;

const LINES = [
  { id: 'f1', quem: 'A' as const, tipo: 'gancho' as const, aulaId: null, texto: 'Sem experiência, eu tenho chance?' },
  { id: 'f2', quem: 'B' as const, tipo: 'conversa' as const, aulaId: null, texto: 'Tem, sim. Experiência não é só carteira assinada.' },
  { id: 'f3', quem: 'A' as const, tipo: 'fecho' as const, aulaId: null, texto: '   ' },
];

function doc(opts: { approved?: boolean; lines?: PodcastLine[] } = {}): CourseDocument {
  const lines: PodcastLine[] = opts.lines ?? LINES;
  return {
    title: 'Primeiro emprego',
    presentation: { voiceProvider: 'elevenlabs', voiceId: 'v-teo' },
    extras: {
      podcast: {
        options: { enabled: false, length: 'curto' },
        script: {
          titulo: 'Episódio 1',
          pergunta: 'Sem experiência, eu tenho chance?',
          blocos: [],
          lines,
          warnings: [],
          ...(opts.approved ? { approval: { hash: podcastScriptHash(lines), at: '2026-11-22T10:00:00Z', by: 'u1' } } : {}),
        },
      },
    },
  } as unknown as CourseDocument;
}

const choice = (over: Partial<{ A: { key: string; lookId: string }; B: { key: string; lookId: string }; aiNotice: boolean }> = {}) =>
  PodcastVideoChoiceSchema.parse({
    presenters: { A: over.A ?? { key: 'marina', lookId: 'look-close-m' }, B: over.B ?? { key: 'teo', lookId: 'look-close-t' } },
    method: 'clips',
    wide: 'split',
    options: { reactions: true, aiNotice: over.aiNotice ?? false, titleCard: true, resolution: '1080p' },
  });

describe('opções de apresentador', () => {
  it('lista visuais prontos sem repetir e com rótulo legível', () => {
    const m = byKey('marina');
    expect(m.usable).toBe(true);
    expect(m.looks).toEqual([
      { lookId: 'look-base-m', label: 'Visual base', previewUrl: '/api/assets/ast_1' },
      { lookId: 'look-close-m', label: 'Estúdio Mesa: Close' },
    ]);
    expect(byKey('teo').looks).toEqual([{ lookId: 'look-close-t', label: 'Estúdio Mesa: Close', previewUrl: 'https://x/t.png' }]);
  });

  it('marca pessoa real e esconde arquivados', () => {
    expect(byKey('ana-real')).toMatchObject({ real: true, captureId: 'pcap_1', usable: true });
    expect(OPTIONS.some((o) => o.key === 'arquivado')).toBe(false);
  });

  it('explica por que não dá para usar', () => {
    expect(byKey('heygen-voz')).toMatchObject({ usable: false, reason: expect.stringContaining('ElevenLabs') });
    expect(byKey('simulada')).toMatchObject({ usable: false, reason: expect.stringContaining('demonstração') });
    expect(byKey('sem-visual')).toMatchObject({ usable: false, reason: expect.stringContaining('visual') });
    expect(byKey('criando')).toMatchObject({ usable: false, reason: expect.stringContaining('criado') });
    // utilizáveis primeiro
    const firstUnusable = OPTIONS.findIndex((o) => !o.usable);
    expect(OPTIONS.slice(firstUnusable).every((o) => !o.usable)).toBe(true);
  });

  it('sugere A pela voz do curso e B pela segunda voz', () => {
    expect(suggestPodcastVideoPair(OPTIONS, { course: 'v-teo', second: 'v-ana-real' })).toEqual({ A: { key: 'teo', lookId: 'look-close-t' }, B: { key: 'ana-real', lookId: 'look-ana' } });
    const s = suggestPodcastVideoPair(OPTIONS, { course: 'v-teo' });
    expect(s.A?.key).toBe('teo');
    expect(s.B && s.B.key !== 'teo').toBe(true);
    expect(suggestPodcastVideoPair([], {})).toEqual({ A: null, B: null });
  });
});

describe('aviso de IA e autorização', () => {
  it('aviso obrigatório só com pessoa real', () => {
    expect(podcastVideoRequiresAiNotice([{ real: false }, { real: false }])).toBe(false);
    expect(podcastVideoRequiresAiNotice([{ real: false }, { real: true }])).toBe(true);
  });

  it('autorização registrada e com termo que cobre o envio', () => {
    const ok = { consentName: 'Ana Souza', consentAt: '2026-11-22T10:00:00Z', consentTermVersion: 'termo-1' };
    expect(realPresenterConsentProblem('Ana', ok, ['termo-1'])).toBeNull();
    expect(realPresenterConsentProblem('Ana', null, ['termo-1'])).toMatch(/não foi encontrado/);
    expect(realPresenterConsentProblem('Ana', { ...ok, consentName: '' }, ['termo-1'])).toMatch(/sem autorização/);
    expect(realPresenterConsentProblem('Ana', { ...ok, consentTermVersion: 'outro' }, ['termo-1'])).toMatch(/novo aceite/);
  });
});

describe('plano da produção', () => {
  it('sem roteiro ou sem aprovação, recusa com orientação', () => {
    expect(() => podcastVideoPlan({ title: 'x', extras: {} } as unknown as CourseDocument, choice(), OPTIONS)).toThrow(/Escreva e aprove o roteiro/);
    expect(() => podcastVideoPlan(doc({ approved: false }), choice(), OPTIONS)).toThrow(/não está aprovado/);
  });

  it('com roteiro aprovado: falas limpas, impressão, partes e apresentadores congelados', () => {
    const plan = podcastVideoPlan(doc({ approved: true }), choice(), OPTIONS);
    expect(plan.scriptHash).toBe(podcastScriptHash(LINES));
    expect(plan.lines.map((l) => l.id)).toEqual(['f1', 'f2']);
    expect(plan.parts.length).toBe(1);
    expect(plan.parts[0]!.inputs.map((i) => i.voice_id)).toEqual(['v-marina', 'v-teo']);
    expect(plan.presenters.A).toMatchObject({ templateKey: 'marina', voiceId: 'v-marina', lookId: 'look-close-m', lookLabel: 'Estúdio Mesa: Close', real: false });
    expect(plan.pergunta).toBe('Sem experiência, eu tenho chance?');
    expect(plan.options.aiNotice).toBe(false);
    expect(plan.aiNoticeForced).toBe(false);
    expect(plan.estimatedSeconds).toBeGreaterThan(0);
  });

  it('força o aviso de IA com pessoa real', () => {
    const plan = podcastVideoPlan(doc({ approved: true }), choice({ B: { key: 'ana-real', lookId: 'look-ana' } }), OPTIONS);
    expect(plan.options.aiNotice).toBe(true);
    expect(plan.aiNoticeForced).toBe(true);
    expect(plan.presenters.B).toMatchObject({ real: true, captureId: 'pcap_1' });
  });

  it('valida a dupla', () => {
    const d = doc({ approved: true });
    expect(() => podcastVideoPlan(d, choice({ B: { key: 'marina', lookId: 'look-base-m' } }), OPTIONS)).toThrow(/dois apresentadores diferentes/);
    expect(() => podcastVideoPlan(d, choice({ B: { key: 'mesma-voz', lookId: 'look-clone' } }), OPTIONS)).toThrow(/mesma voz/);
    expect(() => podcastVideoPlan(d, choice({ B: { key: 'teo', lookId: 'look-close-m' } }), OPTIONS)).toThrow(/não é deste apresentador/);
    expect(() => podcastVideoPlan(d, choice({ B: { key: 'heygen-voz', lookId: 'look-h' } }), OPTIONS)).toThrow(/não pode ser usado/);
    expect(() => podcastVideoPlan(d, choice({ B: { key: 'nao-existe', lookId: 'x' } }), OPTIONS)).toThrow(/não está na biblioteca/);
  });

  it('resumo do roteiro para a tela', () => {
    expect(podcastVideoScriptSummary(doc({ approved: true }))).toMatchObject({ state: 'approved', lines: 2, titulo: 'Episódio 1', hash: podcastScriptHash(LINES) });
    expect(podcastVideoScriptSummary(doc())).toMatchObject({ state: 'pending' });
    expect(podcastVideoScriptSummary({ title: 'x', extras: {} } as unknown as CourseDocument)).toMatchObject({ state: 'none', hash: null, lines: 0 });
  });
});

describe('produção e remontagem', () => {
  it('sorteio estável e positivo a partir da impressão', () => {
    const a = podcastVideoSeedFromHash('abc123');
    expect(a).toBe(podcastVideoSeedFromHash('abc123'));
    expect(a).toBeGreaterThan(0);
    expect(Number.isInteger(a)).toBe(true);
    expect(podcastVideoSeedFromHash('abc124')).not.toBe(a);
  });

  it('partes reaproveitadas entram com áudio, resposta bruta e tempos', () => {
    const plan = podcastVideoPlan(doc({ approved: true }), choice(), OPTIONS);
    const key = plan.parts[0]!.key;
    const seg = [{ voiceId: 'v-marina', start: 0, end: 1, inputIndex: 0 }];
    const parts = podcastVideoJobParts(plan, new Map([[key, { part: { index: 0, key, chars: 1, falaIds: [], inputs: [], assetId: 'ast_a', rawAssetId: 'ast_r', segments: seg }, jobId: 'pvid_old' }]]));
    expect(parts[0]).toMatchObject({ assetId: 'ast_a', rawAssetId: 'ast_r', segments: seg, reusedFrom: 'pvid_old' });
    expect(podcastVideoJobParts(plan, new Map())[0]!.assetId).toBeUndefined();
  });

  it('remontagem: novo sorteio e aviso de IA mantido com pessoa real', () => {
    const fict = { A: { real: false }, B: { real: false } } as never;
    const real = { A: { real: false }, B: { real: true } } as never;
    expect(podcastVideoEditInput({ seed: 7, presenters: fict }, { reshuffle: true })).toEqual({ seed: 8, options: {} });
    expect(podcastVideoEditInput({ seed: 7, presenters: fict }, { options: { reactions: false, titleCard: undefined } })).toEqual({ seed: 7, options: { reactions: false } });
    expect(podcastVideoEditInput({ seed: 7, presenters: real }, { options: { aiNotice: false } })).toEqual({ seed: 7, options: { aiNotice: true } });
  });
});

describe('orçamento (puro)', () => {
  const prices = { elevenLabsUsdPer1kChars: 0.3, heygenUsdPerSecond: 0.0183, heygenCinematicUsdPerSecond: 0.05 };
  const lines = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, quem: (i % 2 ? 'B' : 'A') as 'A' | 'B', tipo: 'conversa' as const, aulaId: null, texto: `Fala número ${i} com algumas palavras para dar tempo de conversa de verdade, sem pressa.` }));
  const plan = podcastVideoPlan(doc({ approved: true, lines }), choice(), OPTIONS);

  it('áudio exato, vídeo estimado; partes reaproveitadas não pagam', () => {
    const q = podcastVideoQuoteFromPlan(plan, new Set(), { simulated: false, prices });
    expect(q.chargedChars).toBe(plan.totalChars);
    expect(q.audioUsd).toBeGreaterThan(0);
    expect(q.takeSeconds).toBeGreaterThan(0);
    expect(q.videoEstimateUsd).toBeGreaterThan(0);
    expect(q.totalEstimateUsd).toBeCloseTo(q.audioUsd + q.videoEstimateUsd + q.wideEstimateUsd, 4);
    const reused = podcastVideoQuoteFromPlan(plan, new Set(plan.parts.map((p) => p.key)), { simulated: false, prices });
    expect(reused.chargedChars).toBe(0);
    expect(reused.audioUsd).toBe(0);
    expect(reused.reusedParts).toBe(plan.parts.length);
  });

  it('duas faixas custam mais que só o que vai ao ar; clipe da dupla entra no total', () => {
    const clips = podcastVideoQuoteFromPlan({ ...plan, method: 'clips' }, new Set(), { simulated: false, prices });
    const tracks = podcastVideoQuoteFromPlan({ ...plan, method: 'tracks' }, new Set(), { simulated: false, prices });
    expect(tracks.takeSeconds).toBeGreaterThan(clips.takeSeconds);
    const bank = podcastVideoQuoteFromPlan({ ...plan, wide: 'bank' }, new Set(), { simulated: false, prices });
    expect(bank.wideEstimateUsd).toBeGreaterThan(0);
  });

  it('simulado: dólares zerados, segundos mantidos', () => {
    const q = podcastVideoQuoteFromPlan(plan, new Set(), { simulated: true, prices });
    expect([q.audioUsd, q.videoEstimateUsd, q.wideEstimateUsd, q.totalEstimateUsd]).toEqual([0, 0, 0, 0]);
    expect(q.takeSeconds).toBeGreaterThan(0);
    expect(q.estimatedSeconds).toBeGreaterThan(0);
  });
});
