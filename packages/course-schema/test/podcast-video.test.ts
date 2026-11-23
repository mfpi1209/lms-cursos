import { describe, expect, it } from 'vitest';
import {
  PODCAST_VIDEO_FPS,
  PODCAST_VIDEO_RULES as R,
  buildPodcastVideoTurns,
  planPodcastVideoCuts,
  planPodcastVideoTakes,
  podcastVideoCoverage,
  podcastVideoCutStats,
  podcastVideoTakeSeconds,
  quotePodcastVideo,
  speakerWindows,
  syntheticPodcastVideoSegments,
  type PodcastVideoCutOptions,
  type PodcastVideoCutPlan,
  type PodcastVideoSegment,
  type PodcastVideoShot,
  type PodcastVideoSpeaker,
  type PodcastVideoTurn,
} from '../src';

type Line = { id: string; quem: PodcastVideoSpeaker; texto: string };

/** Roteiro sintético determinístico: falas de tamanhos variados, alguns "hum" curtíssimos e alguns risos. */
function script(n: number, seed: number): Line[] {
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const lines: Line[] = [];
  for (let i = 0; i < n; i++) {
    const r = rnd();
    const len = r < 0.12 ? 6 : r < 0.6 ? 50 + Math.floor(rnd() * 60) : 120 + Math.floor(rnd() * 160);
    let texto = '';
    while (texto.length < len) texto += 'Isso é uma frase de teste. ';
    if (rnd() < 0.12) texto = `[laughs] ${texto}`;
    lines.push({ id: `f${i}`, quem: i % 2 ? 'B' : 'A', texto: texto.trim() });
  }
  return lines;
}

function episode(n: number, seed: number) {
  const segments = syntheticPodcastVideoSegments(script(n, seed));
  const turns = buildPodcastVideoTurns(segments);
  const duration = Math.round((turns[turns.length - 1]!.end + R.tailOutSeconds) * 1000) / 1000;
  return { segments, turns, duration };
}

const SHORT = episode(8, 11); // ~75 s
const LONG = episode(33, 5); // ~300 s

const SPLIT: PodcastVideoCutOptions = { seed: 7, wide: true, wideSyncsLips: true, reactions: true };
const BANK: PodcastVideoCutOptions = { seed: 7, wide: true, wideSyncsLips: false, reactions: true };
const NONE: PodcastVideoCutOptions = { seed: 7, wide: false, wideSyncsLips: false, reactions: true };
const FRAME = 1 / PODCAST_VIDEO_FPS;
const onFrame = (t: number) => Math.abs(t * PODCAST_VIDEO_FPS - Math.round(t * PODCAST_VIDEO_FPS)) < 1e-6;

function checkShape(plan: PodcastVideoCutPlan) {
  const { shots, duration } = plan;
  expect(shots.length).toBeGreaterThan(0);
  expect(shots[0]!.start).toBe(0);
  expect(shots[shots.length - 1]!.end).toBe(duration);
  shots.forEach((s, i) => {
    expect(s.index).toBe(i);
    expect(s.end).toBeGreaterThan(s.start);
    if (i > 0) {
      expect(s.start).toBe(shots[i - 1]!.end); // sem buraco nem sobreposição
      expect(s.camera).not.toBe(shots[i - 1]!.camera); // nunca a mesma câmera em seguida
      expect(onFrame(s.start)).toBe(true);
    }
    if (shots.length > 1) expect(s.end - s.start).toBeGreaterThanOrEqual(R.minShotSeconds - 1e-6);
  });
}

describe('podcast em vídeo: trechos e vezes de fala', () => {
  it('trechos sintéticos: duração pelos caracteres falados (marcas fora), mínimo 0,6 s, intervalo entre falas', () => {
    const segs = syntheticPodcastVideoSegments(
      [
        { id: 'a', quem: 'A', texto: 'x'.repeat(30) },
        { id: 'b', quem: 'B', texto: '[laughs] Sim.' },
        { id: 'c', quem: 'A', texto: '   ' },
        { id: 'd', quem: 'A', texto: 'y'.repeat(15) },
      ],
      { charsPerSecond: 15, gapSeconds: 0.5, leadIn: 1 },
    );
    expect(segs.map((s) => [s.speaker, s.start, s.end, s.falaIds])).toEqual([
      ['A', 1, 3, ['a']],
      ['B', 3.5, 4.1, ['b']],
      ['A', 4.6, 5.6, ['d']],
    ]);
    expect(segs[1]!.text).toBe('[laughs] Sim.');
  });

  it('vezes: ordena, empurra sobreposição, descarta trecho engolido e junta a mesma pessoa', () => {
    const seg = (speaker: PodcastVideoSpeaker, start: number, end: number, id: string, text = 'Oi.'): PodcastVideoSegment => ({ speaker, start, end, falaIds: [id], text });
    const turns = buildPodcastVideoTurns([
      seg('B', 3, 5, 'b1'),
      seg('A', 1, 2, 'a1'),
      seg('A', 2.2, 3.2, 'a2'), // junta com a1 (0,2 s) e invade B: B é empurrado
      seg('B', 3.5, 4, 'bx'), // engolido por b1
      seg('A', 7, 8, 'a3'),
    ]);
    expect(turns.map((t) => [t.index, t.speaker, t.start, t.end, t.falaIds])).toEqual([
      [0, 'A', 1, 3.2, ['a1', 'a2']],
      [1, 'B', 3.2, 5, ['b1']],
      [2, 'A', 7, 8, ['a3']],
    ]);
    expect(turns[0]!.text).toBe('Oi. Oi.');
  });

  it('riso e fim de frase pela posição dos caracteres falados (marcas não ocupam tempo)', () => {
    const text = 'Abc def. [laughs]Ghi jkl! [jumping in] Mno pq';
    const turns = buildPodcastVideoTurns([{ speaker: 'A', start: 10, end: 20, falaIds: ['f'], text }]);
    const spoken = 'Abc def. Ghi jkl! Mno pq';
    const at = (pos: number) => Math.round((10 + (pos / spoken.length) * 10) * 1000) / 1000;
    expect(turns[0]!.sentenceEnds).toEqual([at(8), at(17)]);
    expect(turns[0]!.laughs).toEqual([at(9)]);
    // as outras marcas de riso também valem (sem diferenciar maiúsculas)
    for (const tag of ['[Laughing]', '[chuckles]', '[giggles]', '[RISOS]', '[rindo]']) {
      expect(buildPodcastVideoTurns([{ speaker: 'B', start: 0, end: 2, falaIds: ['x'], text: `Ok ${tag} sim` }])[0]!.laughs).toHaveLength(1);
    }
    expect(buildPodcastVideoTurns([{ speaker: 'B', start: 0, end: 2, falaIds: ['x'], text: 'Ok [sighs] sim' }])[0]!.laughs).toHaveLength(0);
  });

  it('os roteiros sintéticos dos testes têm ~75 s e ~300 s', () => {
    expect(SHORT.duration).toBeGreaterThan(60);
    expect(SHORT.duration).toBeLessThan(95);
    expect(LONG.duration).toBeGreaterThan(260);
    expect(LONG.duration).toBeLessThan(340);
  });
});

describe('podcast em vídeo: plano de cortes', () => {
  it('determinístico: o mesmo (vezes, duração, opções) dá o mesmo plano, byte a byte; outro seed muda', () => {
    for (const o of [SPLIT, BANK, NONE]) {
      expect(JSON.stringify(planPodcastVideoCuts(LONG.turns, LONG.duration, o))).toBe(JSON.stringify(planPodcastVideoCuts(LONG.turns, LONG.duration, o)));
    }
    expect(JSON.stringify(planPodcastVideoCuts(LONG.turns, LONG.duration, { ...SPLIT, seed: 8 }).shots)).not.toBe(JSON.stringify(planPodcastVideoCuts(LONG.turns, LONG.duration, SPLIT).shots));
  });

  it('cobertura exata de [0, duração], em quadros, sem câmera repetida e sem plano menor que 1 s', () => {
    for (const ep of [SHORT, LONG]) {
      for (const o of [SPLIT, BANK, NONE, { ...SPLIT, reactions: false }]) checkShape(planPodcastVideoCuts(ep.turns, ep.duration, o));
    }
  });

  it('sem vezes de fala: um plano só (aberto quando há, senão A)', () => {
    expect(planPodcastVideoCuts([], 10, SPLIT).shots).toEqual([{ index: 0, camera: 'W', start: 0, end: 10, reason: 'abertura' }]);
    expect(planPodcastVideoCuts([], 10, NONE).shots.map((s) => s.camera)).toEqual(['A']);
  });

  it('o corte chega de 0,3 a 1 s depois de a outra pessoa começar a falar', () => {
    for (const ep of [SHORT, LONG]) {
      const plan = planPodcastVideoCuts(ep.turns, ep.duration, { ...NONE, reactions: false });
      const cuts = plan.shots.slice(1);
      expect(cuts.length).toBeGreaterThan(3);
      for (const s of cuts) {
        const t = ep.turns[s.turnIndex!]!;
        expect(s.reason).toBe('fala');
        expect(s.camera).toBe(t.speaker);
        expect(s.start - t.start).toBeGreaterThanOrEqual(R.cutDelayMin - FRAME / 2 - 1e-6);
        expect(s.start - t.start).toBeLessThanOrEqual(R.cutDelayMax + FRAME / 2 + 1e-6);
      }
    }
  });

  it('fala curtíssima não ganha câmera (voz fora de quadro)', () => {
    const segs = syntheticPodcastVideoSegments([
      { id: 'a1', quem: 'A', texto: 'a'.repeat(150) },
      { id: 'b1', quem: 'B', texto: 'Hum.' },
      { id: 'a2', quem: 'A', texto: 'a'.repeat(150) },
      { id: 'b2', quem: 'B', texto: 'b'.repeat(150) },
    ]);
    const turns = buildPodcastVideoTurns(segs);
    expect(turns[1]!.end - turns[1]!.start).toBeLessThanOrEqual(R.offscreenTurnMaxSeconds);
    const plan = planPodcastVideoCuts(turns, turns[3]!.end + 1, { ...NONE, reactions: false });
    expect(plan.shots.map((s) => s.camera)).toEqual(['A', 'B']);
    expect(plan.shots[1]!.turnIndex).toBe(3);
    expect(plan.shots.some((s) => s.turnIndex === 1)).toBe(false);
  });

  it('com plano aberto, a abertura é aberta até depois da primeira fala; sem aberto, nenhum W', () => {
    for (const ep of [SHORT, LONG]) {
      for (const o of [SPLIT, BANK]) {
        const plan = planPodcastVideoCuts(ep.turns, ep.duration, o);
        expect(plan.shots[0]!.camera).toBe('W');
        expect(plan.shots[0]!.reason).toBe('abertura');
        expect(plan.shots[0]!.end).toBeGreaterThanOrEqual(Math.max(R.openingWideSeconds, ep.turns[0]!.start) - FRAME);
        expect(plan.shots[plan.shots.length - 1]!.camera).toBe('W'); // fecho
      }
      const none = planPodcastVideoCuts(ep.turns, ep.duration, NONE);
      expect(none.shots.some((s) => s.camera === 'W')).toBe(false);
      expect(none.notes.join(' ')).toMatch(/Sem plano aberto/);
    }
  });

  it('fatia do aberto nunca passa de 20%; no roteiro longo em tela dividida as fatias ficam perto das metas', () => {
    for (const ep of [SHORT, LONG]) for (const o of [SPLIT, BANK]) expect(planPodcastVideoCuts(ep.turns, ep.duration, o).stats.wideShare).toBeLessThanOrEqual(R.wideMaxShare + 0.01);
    const s = planPodcastVideoCuts(LONG.turns, LONG.duration, SPLIT).stats;
    expect(s.speakerCloseShare).toBeGreaterThanOrEqual(0.65);
    expect(s.speakerCloseShare).toBeLessThanOrEqual(0.9);
    expect(s.wideShare).toBeGreaterThanOrEqual(0.08);
    expect(s.wideShare).toBeLessThanOrEqual(0.2);
    expect(s.reactions).toBeGreaterThan(0);
    // abertos separados por pelo menos 10 s (fora abertura e fecho, que entram sempre)
    const wides = planPodcastVideoCuts(LONG.turns, LONG.duration, SPLIT).shots.filter((x) => x.camera === 'W');
    for (let i = 1; i < wides.length; i++) expect(wides[i]!.start - wides[i - 1]!.end).toBeGreaterThanOrEqual(R.wideMinGapSeconds - 2 * FRAME);
  });

  it('aberto sem sincronia labial (clipe da dupla) cobre no máximo ~1,5 s de fala em cada entrada, fora a abertura', () => {
    const plan = planPodcastVideoCuts(LONG.turns, LONG.duration, BANK);
    const speech = (s: PodcastVideoShot) => LONG.turns.reduce((n, t) => n + Math.max(0, Math.min(s.end, t.end) - Math.max(s.start, t.start)), 0);
    for (const s of plan.shots.filter((x) => x.camera === 'W' && x.reason !== 'abertura')) expect(speech(s)).toBeLessThanOrEqual(1.5 + 2 * FRAME);
  });

  it('reações só em close longo de quem fala, fora das guardas de começo e fim, de 1,2 a 2,6 s', () => {
    let seen = 0;
    for (const ep of [SHORT, LONG]) {
      for (const o of [SPLIT, NONE]) {
        const shots = planPodcastVideoCuts(ep.turns, ep.duration, o).shots;
        shots.forEach((s, i) => {
          if (s.reason !== 'reacao') return;
          seen++;
          const prev = shots[i - 1]!;
          const next = shots[i + 1]!;
          expect(s.camera).not.toBe('W');
          expect(prev.camera).toBe(next.camera); // dentro do close da outra pessoa
          expect(prev.camera).not.toBe(s.camera);
          expect(next.end - prev.start).toBeGreaterThan(R.reactionMinShotSeconds);
          expect(s.start - prev.start).toBeGreaterThanOrEqual(R.reactionHeadGuard - FRAME);
          expect(next.end - s.end).toBeGreaterThanOrEqual(R.reactionTailGuard - FRAME);
          expect(s.end - s.start).toBeGreaterThanOrEqual(R.reactionMinSeconds - FRAME);
          expect(s.end - s.start).toBeLessThanOrEqual(R.reactionMaxSeconds + FRAME);
        });
      }
      expect(planPodcastVideoCuts(ep.turns, ep.duration, { ...NONE, reactions: false }).shots.some((s) => s.reason === 'reacao')).toBe(false);
    }
    expect(seen).toBeGreaterThan(2);
  });

  it('medidas: fatias somam 1 e a mediana/mais longo batem com os planos', () => {
    const plan = planPodcastVideoCuts(LONG.turns, LONG.duration, SPLIT);
    const s = plan.stats;
    expect(s.speakerCloseShare + s.reactionShare + s.wideShare).toBeCloseTo(1, 3);
    expect(s.shots).toBe(plan.shots.length);
    expect(s.longestShotSeconds).toBeCloseTo(Math.max(...plan.shots.map((x) => x.end - x.start)), 3);
    expect(podcastVideoCutStats(plan.shots, LONG.turns, LONG.duration)).toEqual(s);
    // close da outra pessoa enquanto alguém fala conta como reação
    const t: PodcastVideoTurn = { index: 0, speaker: 'A', start: 0, end: 10, falaIds: [], text: '', laughs: [], sentenceEnds: [] };
    const st = podcastVideoCutStats([{ index: 0, camera: 'A', start: 0, end: 6, reason: 'fala' }, { index: 1, camera: 'B', start: 6, end: 10, reason: 'reacao' }], [t], 10);
    expect([st.speakerCloseShare, st.reactionShare, st.wideShare, st.medianShotSeconds]).toEqual([0.6, 0.4, 0, 5]);
  });
});

describe('podcast em vídeo: tomadas e cobertura', () => {
  const covers = (wins: Array<[number, number]>, a: number, b: number) => wins.some(([x, y]) => x <= a + 1e-6 && y >= b - 1e-6);

  it('clips: as tomadas cobrem todo plano de cada apresentador (e os dois no aberto em tela dividida)', () => {
    for (const ep of [SHORT, LONG]) {
      const plan = planPodcastVideoCuts(ep.turns, ep.duration, SPLIT);
      const takes = planPodcastVideoTakes(plan, { method: 'clips', wideNeedsBoth: true });
      const cov = podcastVideoCoverage(takes);
      for (const s of plan.shots) {
        if (s.camera === 'W') {
          expect(covers(cov.A, s.start, s.end) && covers(cov.B, s.start, s.end)).toBe(true);
        } else expect(covers(cov[s.camera], s.start, s.end)).toBe(true);
      }
      for (const t of takes) {
        expect(t.to - t.from).toBeGreaterThanOrEqual(3 - 1e-6);
        expect(t.to - t.from).toBeLessThanOrEqual(150 + 1e-6);
        expect(t.from).toBeGreaterThanOrEqual(0);
        expect(t.to).toBeLessThanOrEqual(ep.duration);
      }
      expect(takes.filter((t) => t.presenter === 'A').map((t) => t.id)).toEqual(takes.filter((t) => t.presenter === 'A').map((_, i) => `A-${String(i).padStart(3, '0')}`));
      // clips custa menos que duas faixas inteiras
      expect(podcastVideoTakeSeconds(takes)).toBeLessThan(2 * ep.duration);
    }
    // com o clipe da dupla, o aberto não pede imagem dos dois
    const bank = planPodcastVideoCuts(LONG.turns, LONG.duration, BANK);
    const both = podcastVideoTakeSeconds(planPodcastVideoTakes(bank, { method: 'clips', wideNeedsBoth: true }));
    expect(podcastVideoTakeSeconds(planPodcastVideoTakes(bank, { method: 'clips', wideNeedsBoth: false }))).toBeLessThan(both);
  });

  it('tracks: cada apresentador cobre [0, duração]; acima do limite parte num ponto fora do ar, com 0,5 s de sobreposição', () => {
    const plan = planPodcastVideoCuts(LONG.turns, LONG.duration, SPLIT);
    const whole = planPodcastVideoTakes(plan, { method: 'tracks', wideNeedsBoth: true, maxTakeSeconds: 1000 });
    expect(whole.map((t) => [t.id, t.from, t.to])).toEqual([['A-000', 0, LONG.duration], ['B-000', 0, LONG.duration]]);
    const takes = planPodcastVideoTakes(plan, { method: 'tracks', wideNeedsBoth: true, maxTakeSeconds: 60 });
    for (const P of ['A', 'B'] as const) {
      const mine = takes.filter((t) => t.presenter === P);
      expect(mine.length).toBeGreaterThanOrEqual(5);
      expect(mine[0]!.from).toBe(0);
      expect(mine[mine.length - 1]!.to).toBe(LONG.duration);
      expect(podcastVideoCoverage(mine)[P]).toEqual([[0, LONG.duration]]);
      const otherStarts = new Set(plan.shots.filter((s) => s.camera !== P && s.camera !== 'W').map((s) => s.start));
      let atOffAir = 0;
      for (let i = 0; i < mine.length; i++) {
        expect(mine[i]!.to - mine[i]!.from).toBeLessThanOrEqual(60 + 1e-6);
        if (i > 0) {
          expect(mine[i - 1]!.to - mine[i]!.from).toBeCloseTo(0.5, 3);
          if (otherStarts.has(mine[i]!.from)) atOffAir++;
        }
      }
      expect(atOffAir).toBeGreaterThanOrEqual(mine.length - 2);
    }
  });

  it('coverage parcial: nunca escolhe câmera sem imagem quando há alternativa; sem alternativa, avisa', () => {
    const plan = planPodcastVideoCuts(LONG.turns, LONG.duration, SPLIT);
    const takes = planPodcastVideoTakes(plan, { method: 'clips', wideNeedsBoth: true });
    // perde uma tomada de A no meio do episódio
    const lost = takes.filter((t) => t.presenter === 'A')[Math.floor(takes.filter((t) => t.presenter === 'A').length / 2)]!;
    const cov = podcastVideoCoverage(takes.filter((t) => t !== lost));
    const re = planPodcastVideoCuts(LONG.turns, LONG.duration, { ...SPLIT, coverage: cov });
    checkShape(re);
    const has = (c: 'A' | 'B' | 'W', a: number, b: number) => (c === 'W' ? covers(cov.A, a, b) && covers(cov.B, a, b) : covers(cov[c], a, b));
    const eps = FRAME + 0.002;
    const hasLoose = (c: 'A' | 'B' | 'W', a: number, b: number) => has(c, a + eps, b - eps);
    for (const s of re.shots) {
      if (hasLoose(s.camera, s.start, s.end)) continue;
      // sem imagem para a câmera escolhida: então nenhuma outra tinha
      for (const c of ['A', 'B', 'W'] as const) expect(has(c, s.start, s.end)).toBe(false);
    }
    // cobertura total = o mesmo plano
    expect(planPodcastVideoCuts(LONG.turns, LONG.duration, { ...SPLIT, coverage: podcastVideoCoverage(takes) }).shots).toEqual(plan.shots);
    // ninguém com imagem num trecho: nota
    const empty = planPodcastVideoCuts(SHORT.turns, SHORT.duration, { ...NONE, coverage: { A: [[0, 20]], B: [[0, 20]] } });
    expect(empty.notes.join(' ')).toMatch(/sem imagem gravada/);
  });

  it('cobertura: janelas fundidas e ordenadas por apresentador', () => {
    expect(podcastVideoCoverage([
      { presenter: 'A', from: 10, to: 20 },
      { presenter: 'A', from: 0, to: 5 },
      { presenter: 'A', from: 4, to: 8 },
      { presenter: 'B', from: 3, to: 6 },
    ])).toEqual({ A: [[0, 8], [10, 20]], B: [[3, 6]] });
  });

  it('speakerWindows: só a voz de quem fala, com folga, sem invadir a vez da outra pessoa', () => {
    const t = (index: number, speaker: PodcastVideoSpeaker, start: number, end: number): PodcastVideoTurn => ({ index, speaker, start, end, falaIds: [], text: '', laughs: [], sentenceEnds: [] });
    const turns = [t(0, 'A', 1, 3), t(1, 'B', 3.02, 5), t(2, 'A', 5.5, 7), t(3, 'A', 7.05, 8), t(4, 'B', 9, 10)];
    expect(speakerWindows(turns, 'A', { from: 0, to: 10 })).toEqual([[0.94, 3.02], [5.44, 8.06]]);
    expect(speakerWindows(turns, 'B', { from: 0, to: 10 })).toEqual([[3, 5.06], [8.94, 10]]);
    // limitado à janela pedida
    expect(speakerWindows(turns, 'A', { from: 6, to: 7.5 })).toEqual([[6, 7.5]]);
    for (const ep of [LONG]) {
      for (const [a, b] of speakerWindows(ep.turns, 'A', { from: 0, to: ep.duration })) {
        for (const o of ep.turns.filter((x) => x.speaker === 'B')) expect(Math.min(b, o.end) - Math.max(a, o.start)).toBeLessThanOrEqual(1e-9);
      }
    }
  });

  it('orçamento: áudio por caractere, vídeo e clipe da dupla por segundo, 6 casas', () => {
    const q = quotePodcastVideo({ chargedChars: 1125, takeSeconds: 150, wideBankSeconds: 10, prices: { elevenLabsUsdPer1kChars: 0.3, heygenUsdPerSecond: 0.0183, heygenCinematicUsdPerSecond: 0.12 } });
    expect(q).toEqual({ audioUsd: 0.3375, videoUsd: 2.745, wideUsd: 1.2, totalUsd: 4.2825 });
    expect(quotePodcastVideo({ chargedChars: 1, takeSeconds: 0, wideBankSeconds: 0, prices: { elevenLabsUsdPer1kChars: 0.0000001, heygenUsdPerSecond: 1, heygenCinematicUsdPerSecond: 1 } }).totalUsd).toBe(0);
  });
});
