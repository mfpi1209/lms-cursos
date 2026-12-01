import { describe, expect, it } from 'vitest';
import {
  advanceRealPresenter,
  ElevenLabsAdapter,
  ElevenLabsError,
  HeyGenLooksAdapter,
  realPresenterVoiceName,
  SimulatedHeyGenLooks,
  SimulatedVoiceCloner,
  type RealPresenterState,
  type VoiceCloner,
} from '../src';

const spec = { captureId: 'pcap_abc12345', name: 'Júlia', pronoun: 'she' as const, studioLabel: '8', sceneryPrompt: 'studio: navy panels' };
const ref = { base64: Buffer.from('png').toString('base64'), mediaType: 'image/png' };
const photo = { base64: Buffer.from('jpeg-da-pessoa').toString('base64'), mediaType: 'image/jpeg' };
const sample = { bytes: new Uint8Array([1, 2, 3]), mime: 'audio/mpeg', filename: 'voz.mp3' };

/** fornecedores simulados que contam o que foi pedido e o que foi lido do storage */
function counting(over: { existingVoice?: string } = {}) {
  const sim = new SimulatedHeyGenLooks();
  const c = {
    looksCalls: 0,
    photoCalls: 0,
    cloneCalls: 0,
    photoReads: 0,
    sampleReads: 0,
    photoKeys: [] as string[],
    looks: {
      simulated: true,
      async createCharacterFromPhoto(i: Parameters<SimulatedHeyGenLooks['createCharacterFromPhoto']>[0]) { c.looksCalls++; c.photoCalls++; c.photoKeys.push(i.idempotencyKey); return sim.createCharacterFromPhoto(i); },
      async generateLookFromPrompt(i: Parameters<SimulatedHeyGenLooks['generateLookFromPrompt']>[0]) { c.looksCalls++; return sim.generateLookFromPrompt(i); },
      getLookGeneration: (id: string) => sim.getLookGeneration(id),
      deleteAvatarGroup: async () => undefined,
    },
    voices: {
      simulated: true,
      findVoiceIdByName: async () => over.existingVoice ?? null,
      async cloneVoice(i: { name: string }) { c.cloneCalls++; return new SimulatedVoiceCloner().cloneVoice(i); },
      deleteVoice: async () => undefined,
    } satisfies VoiceCloner,
    input: (state: RealPresenterState, extra: { retryFailed?: boolean } = {}) => ({
      spec,
      state,
      workspaceId: 'wsp_1',
      photoSha256: 'a'.repeat(64),
      photo: async () => { c.photoReads++; return photo; },
      referenceImage: ref,
      voiceSamples: async () => { c.sampleReads++; return [sample]; },
      ...extra,
    }),
  };
  return c;
}

async function run(c: ReturnType<typeof counting>, state: RealPresenterState = { cameras: [] }) {
  const steps: string[] = [];
  for (let i = 0; i < 8; i++) {
    const r = await advanceRealPresenter(c.input(state), { looks: c.looks, voices: c.voices });
    state = r.state;
    steps.push(r.step);
    if (r.done) break;
  }
  return { state, steps };
}

describe('apresentador real: avatar pela foto + câmeras + voz clonada', () => {
  it('foto → 3 câmeras → voz → pronto; 4 visuais e 1 clonagem, cada arquivo lido uma vez só', async () => {
    const c = counting();
    const { state, steps } = await run(c);
    expect(steps).toEqual(['character', 'cameras', 'voice', 'done']);
    expect(c.looksCalls).toBe(4);
    expect(c.photoCalls).toBe(1);
    expect(c.cloneCalls).toBe(1);
    expect(c.photoReads).toBe(1);
    expect(c.sampleReads).toBe(1);
    expect(state.groupId).toMatch(/^sim_group_/);
    expect(state.voice).toEqual({ voiceId: SimulatedVoiceCloner.voiceIdFor(realPresenterVoiceName(spec)), voiceName: 'Júlia · pcap_abc12345' });
    expect(state.cameras.map((x) => x.id)).toEqual(['cam_julia8_esq', 'cam_julia8_dir', 'cam_julia8_34']);
    expect(state.base!.generationPrompt).toMatch(/pessoa real, com autorização/);
    // retomar com tudo pronto: nada é pedido nem lido de novo
    const again = await advanceRealPresenter(c.input(state), { looks: c.looks, voices: c.voices });
    expect(again.done).toBe(true);
    expect(again.changed).toBe(false);
    expect(c.looksCalls).toBe(4);
    expect(c.cloneCalls).toBe(1);
    expect(c.sampleReads).toBe(1);
  });

  it('as três gravações vão juntas numa clonagem só', async () => {
    const c = counting();
    const sent: number[] = [];
    const three = [1, 2, 3].map((i) => ({ bytes: new Uint8Array(i), mime: 'audio/mpeg', filename: `voz-${i}.mp3` }));
    const voices: VoiceCloner = { ...c.voices, async cloneVoice(i) { sent.push(i.files.length); return c.voices.cloneVoice(i); } };
    let state: RealPresenterState = { cameras: [] };
    for (let i = 0; i < 4; i++) {
      const r = await advanceRealPresenter({ ...c.input(state), voiceSamples: async () => three }, { looks: c.looks, voices });
      state = r.state;
      if (r.done) break;
    }
    expect(sent).toEqual([3]);
    expect(state.voice?.voiceId).toBeTruthy();
  });

  it('a voz só é enviada depois do avatar e das câmeras prontos', async () => {
    const c = counting();
    let state: RealPresenterState = { cameras: [] };
    for (let i = 0; i < 2; i++) state = (await advanceRealPresenter(c.input(state), { looks: c.looks, voices: c.voices })).state;
    expect(c.looksCalls).toBe(4);
    expect(c.cloneCalls).toBe(0);
    expect(c.sampleReads).toBe(0);
  });

  it('voz já clonada numa tentativa anterior é reaproveitada pelo nome (sem clonar de novo)', async () => {
    const c = counting({ existingVoice: 'voz_ja_existe' });
    const { state } = await run(c);
    expect(c.cloneCalls).toBe(0);
    expect(c.sampleReads).toBe(0);
    expect(state.voice?.voiceId).toBe('voz_ja_existe');
  });

  it('foto recusada para o fluxo sem enviar a voz; pedir de novo usa outra chave de idempotência', async () => {
    const c = counting();
    let state = (await advanceRealPresenter(c.input({ cameras: [] }), { looks: c.looks, voices: c.voices })).state;
    const refusing = { ...c.looks, getLookGeneration: async () => ({ status: 'failed' as const, error: 'moderation_failed' }) };
    const failed = await advanceRealPresenter(c.input(state), { looks: refusing, voices: c.voices });
    expect(failed.step).toBe('failed');
    expect(failed.error).toMatch(/moderation_failed/);
    expect(c.cloneCalls).toBe(0);
    state = failed.state;
    const retry = await advanceRealPresenter(c.input(state, { retryFailed: true }), { looks: c.looks, voices: c.voices });
    expect(retry.step).toBe('character');
    expect(retry.state.baseAttempt).toBe(1);
    expect(c.photoKeys).toHaveLength(2);
    expect(c.photoKeys[0]).not.toBe(c.photoKeys[1]);
  });

  it('falha na clonagem não perde o que já está pronto', async () => {
    const c = counting();
    let state: RealPresenterState = { cameras: [] };
    for (let i = 0; i < 3; i++) state = (await advanceRealPresenter(c.input(state), { looks: c.looks, voices: c.voices })).state;
    const broken: VoiceCloner = { ...c.voices, cloneVoice: async () => { throw new ElevenLabsError(403, 'plano sem clonagem'); } };
    await expect(advanceRealPresenter(c.input(state), { looks: c.looks, voices: broken })).rejects.toThrow(/plano sem clonagem/);
    expect(state.cameras.every((x) => x.status === 'ready')).toBe(true);
    expect(state.voice).toBeUndefined();
  });
});

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  }) as typeof fetch;
  return { impl, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('HeyGen: avatar por foto e exclusão do personagem', () => {
  it('POST /v3/avatars type=photo com a foto embutida e a Idempotency-Key; devolve look e grupo', async () => {
    const f = fakeFetch(() => json({ data: { avatar_item: { id: 'look_1', group_id: 'grp_1' }, avatar_group: { id: 'grp_1' } } }));
    const r = await new HeyGenLooksAdapter('k', 'https://h.test', f.impl).createCharacterFromPhoto({ name: 'Júlia · base', photo, idempotencyKey: 'lookgen:abc' });
    expect(r).toEqual({ generationId: 'look_1', groupId: 'grp_1' });
    expect(f.calls[0]!.url).toBe('https://h.test/v3/avatars');
    expect(new Headers(f.calls[0]!.init.headers).get('Idempotency-Key')).toBe('lookgen:abc');
    expect(JSON.parse(String(f.calls[0]!.init.body))).toEqual({ type: 'photo', name: 'Júlia · base', file: { type: 'base64', media_type: 'image/jpeg', data: photo.base64 } });
  });

  it('recusa foto que não é PNG ou JPEG, vazia ou acima de 5 MB, sem chamar o HeyGen', async () => {
    const f = fakeFetch(() => json({}));
    const a = new HeyGenLooksAdapter('k', 'https://h.test', f.impl);
    await expect(a.createCharacterFromPhoto({ name: 'x', photo: { base64: photo.base64, mediaType: 'image/webp' }, idempotencyKey: 'k1' })).rejects.toThrow(/PNG ou JPEG/);
    await expect(a.createCharacterFromPhoto({ name: 'x', photo: { base64: '', mediaType: 'image/png' }, idempotencyKey: 'k1' })).rejects.toThrow(/vazia/);
    await expect(a.createCharacterFromPhoto({ name: 'x', photo: { base64: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64'), mediaType: 'image/png' }, idempotencyKey: 'k1' })).rejects.toThrow(/5 MB/);
    expect(f.calls).toHaveLength(0);
  });

  it('a consulta do look traz o grupo', async () => {
    const f = fakeFetch(() => json({ data: { id: 'look_1', status: 'completed', group_id: 'grp_1', preview_image_url: 'https://p/x.png' } }));
    expect(await new HeyGenLooksAdapter('k', 'https://h.test', f.impl).getLookGeneration('look_1')).toMatchObject({ status: 'completed', lookId: 'look_1', groupId: 'grp_1' });
  });

  it('DELETE /v3/avatars/{grupo}; 404 conta como apagado; outro erro sobe', async () => {
    const ok = fakeFetch(() => json({ data: { id: 'grp_1' } }));
    await new HeyGenLooksAdapter('k', 'https://h.test', ok.impl).deleteAvatarGroup('grp_1');
    expect(ok.calls[0]!.url).toBe('https://h.test/v3/avatars/grp_1');
    expect(ok.calls[0]!.init.method).toBe('DELETE');
    const gone = fakeFetch(() => json({ error: { code: 'avatar_not_found', message: 'x' } }, 404));
    await expect(new HeyGenLooksAdapter('k', 'https://h.test', gone.impl).deleteAvatarGroup('grp_1')).resolves.toBeUndefined();
    const down = fakeFetch(() => json({ error: { code: 'internal', message: 'x' } }, 500));
    await expect(new HeyGenLooksAdapter('k', 'https://h.test', down.impl).deleteAvatarGroup('grp_1')).rejects.toThrow();
  });
});

describe('ElevenLabs: clonagem e exclusão de voz', () => {
  it('POST /v1/voices/add em multipart, com nome, arquivo e idioma', async () => {
    const f = fakeFetch(() => json({ voice_id: 'v_1', requires_verification: false }));
    const r = await new ElevenLabsAdapter('k', 'https://e.test', f.impl).cloneVoice({ name: 'Júlia · pcap_abc12345', files: [sample], labels: { language: 'pt' } });
    expect(r).toEqual({ voiceId: 'v_1', requiresVerification: false });
    expect(f.calls[0]!.url).toBe('https://e.test/v1/voices/add');
    const form = f.calls[0]!.init.body as FormData;
    expect(form.get('name')).toBe('Júlia · pcap_abc12345');
    expect(form.get('labels')).toBe('{"language":"pt"}');
    const file = form.get('files') as File;
    expect(file.name).toBe('voz.mp3');
    expect(file.type).toBe('audio/mpeg');
    expect(file.size).toBe(3);
  });

  it('as três gravações vão no mesmo pedido multipart, na ordem', async () => {
    const f = fakeFetch(() => json({ voice_id: 'v_3', requires_verification: false }));
    const files = [
      { bytes: new Uint8Array([1]), mime: 'audio/mpeg', filename: 'voz-1.mp3' },
      { bytes: new Uint8Array([1, 2]), mime: 'audio/wav', filename: 'voz-2.wav' },
      { bytes: new Uint8Array([1, 2, 3]), mime: 'audio/mpeg', filename: 'voz-3.mp3' },
    ];
    await new ElevenLabsAdapter('k', 'https://e.test', f.impl).cloneVoice({ name: 'Júlia · pcap_abc12345', files });
    expect(f.calls).toHaveLength(1);
    const sent = (f.calls[0]!.init.body as FormData).getAll('files') as File[];
    expect(sent.map((x) => [x.name, x.type, x.size])).toEqual([['voz-1.mp3', 'audio/mpeg', 1], ['voz-2.wav', 'audio/wav', 2], ['voz-3.mp3', 'audio/mpeg', 3]]);
  });

  it('lista vazia ou arquivo vazio é recusado sem chamar o ElevenLabs', async () => {
    const f = fakeFetch(() => json({ voice_id: 'v' }));
    const a = new ElevenLabsAdapter('k', 'https://e.test', f.impl);
    await expect(a.cloneVoice({ name: 'x', files: [] })).rejects.toMatchObject({ status: 400, retryable: false });
    await expect(a.cloneVoice({ name: 'x', files: [sample, { ...sample, bytes: new Uint8Array() }] })).rejects.toThrow(/vazia/);
    expect(f.calls).toHaveLength(0);
  });

  it('erro do fornecedor sobe; 200 sem voice_id não é repetível (a voz pode existir)', async () => {
    const denied = fakeFetch(() => json({ detail: { status: 'can_not_use_instant_voice_cloning' } }, 403));
    await expect(new ElevenLabsAdapter('k', 'https://e.test', denied.impl).cloneVoice({ name: 'x', files: [sample] })).rejects.toMatchObject({ status: 403, retryable: false });
    const odd = fakeFetch(() => json({}));
    await expect(new ElevenLabsAdapter('k', 'https://e.test', odd.impl).cloneVoice({ name: 'x', files: [sample] })).rejects.toMatchObject({ status: 200, retryable: false });
  });

  it('procura a voz pelo nome exato', async () => {
    const f = fakeFetch(() => json({ voices: [{ voice_id: 'a', name: 'Júlia · pcap_outro' }, { voice_id: 'b', name: 'Júlia · pcap_abc12345' }] }));
    const a = new ElevenLabsAdapter('k', 'https://e.test', f.impl);
    expect(await a.findVoiceIdByName('Júlia · pcap_abc12345')).toBe('b');
    expect(await a.findVoiceIdByName('Júlia · pcap_nao')).toBeNull();
  });

  it('DELETE /v1/voices/{id}; voz que já não existe conta como apagada', async () => {
    const ok = fakeFetch(() => json({ status: 'ok' }));
    await new ElevenLabsAdapter('k', 'https://e.test', ok.impl).deleteVoice('v_1');
    expect(ok.calls[0]!.url).toBe('https://e.test/v1/voices/v_1');
    expect(ok.calls[0]!.init.method).toBe('DELETE');
    const gone = fakeFetch(() => json({ detail: { status: 'voice_does_not_exist' } }, 400));
    await expect(new ElevenLabsAdapter('k', 'https://e.test', gone.impl).deleteVoice('v_1')).resolves.toBeUndefined();
    const down = fakeFetch(() => json({}, 500));
    await expect(new ElevenLabsAdapter('k', 'https://e.test', down.impl).deleteVoice('v_1')).rejects.toThrow();
  });
});
