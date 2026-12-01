import { createHash } from 'node:crypto';
import { HEYGEN_PROMPT_MAX } from './heygen-looks';

/**
 * "Produção do visual" do apresentador REAL (o modo vaidade): um visual novo da MESMA pessoa, gerado no HeyGen a partir
 * do avatar pela foto (`generateLookFromPrompt` com o visual de origem), com roupa, cabelo, barba, maquiagem, luz e
 * retoque escolhidos numa lista fechada. Nenhum texto livre vai direto ao fornecedor: cada opção vira uma frase fixa em
 * inglês, e a observação curta do autor entra saneada, depois dos limites.
 *
 * Os limites duros vêm primeiro no pedido e valem sempre: mesma pessoa; não mudar traços, formato do rosto, cor dos
 * olhos, tom de pele, corpo nem idade; não pôr nem tirar óculos; cabelo sem mudar cor nem comprimento; sem texto,
 * logotipo ou outras pessoas. O teste manual (`podcast-cursos/_trabalho/teste-visual/vaidade-teste.mjs`) mostrou retoque
 * mais forte que o pedido: por isso a textura natural da pele é pedida em toda opção de retoque.
 *
 * Puro: nada aqui chama fornecedor. PAGO quem usa (cada opção é uma imagem, ≈ 1 crédito de API do HeyGen).
 */

export const STYLING_OUTFITS = ['keep', 'tshirt', 'polo', 'dress_shirt', 'dress_shirt_blazer', 'sweater', 'blouse', 'blouse_blazer', 'dress'] as const;
export type StylingOutfit = (typeof STYLING_OUTFITS)[number];
export const STYLING_COLORS = ['navy', 'white', 'black', 'gray', 'beige', 'light_blue', 'dark_green', 'burgundy'] as const;
export type StylingColor = (typeof STYLING_COLORS)[number];
export const STYLING_HAIR = ['keep', 'neat', 'slicked_back', 'loose_neat', 'tied'] as const;
export type StylingHair = (typeof STYLING_HAIR)[number];
export const STYLING_BEARD = ['keep', 'trimmed'] as const;
export type StylingBeard = (typeof STYLING_BEARD)[number];
export const STYLING_MAKEUP = ['keep', 'natural'] as const;
export type StylingMakeup = (typeof STYLING_MAKEUP)[number];
export const STYLING_LIGHTING = ['keep', 'studio_soft'] as const;
export type StylingLighting = (typeof STYLING_LIGHTING)[number];
export const STYLING_SKIN = ['none', 'light'] as const;
export type StylingSkin = (typeof STYLING_SKIN)[number];

/** observação curta do autor (entra como "Additional styling note") */
export const STYLING_NOTE_MAX = 120;
/** opções por pedido (cada uma é uma imagem paga) */
export const STYLING_MAX_OPTIONS = 2;

export interface PresenterStylingOptions {
  outfit: StylingOutfit;
  /** só com uma peça escolhida (com "manter a da foto" não há cor) */
  color?: StylingColor;
  hair: StylingHair;
  beard: StylingBeard;
  makeup: StylingMakeup;
  lighting: StylingLighting;
  skin: StylingSkin;
  note?: string;
}

export const DEFAULT_STYLING_OPTIONS: PresenterStylingOptions = { outfit: 'keep', hair: 'keep', beard: 'keep', makeup: 'keep', lighting: 'keep', skin: 'none' };

/** Rótulos em português, na ordem da tela. A roupa vem em grupos para homem e mulher acharem a sua, sem separar por gênero. */
export const STYLING_OUTFIT_GROUPS: ReadonlyArray<{ label: string; outfits: readonly StylingOutfit[] }> = [
  { label: 'Como na foto', outfits: ['keep'] },
  { label: 'Camisas e polos', outfits: ['tshirt', 'polo', 'dress_shirt', 'sweater'] },
  { label: 'Blusas e vestidos', outfits: ['blouse', 'dress'] },
  { label: 'Com blazer', outfits: ['dress_shirt_blazer', 'blouse_blazer'] },
];

export const STYLING_LABELS = {
  outfit: {
    keep: 'Manter a roupa da foto',
    tshirt: 'Camiseta lisa',
    polo: 'Polo',
    dress_shirt: 'Camisa social',
    dress_shirt_blazer: 'Camisa social com blazer',
    sweater: 'Suéter ou malha',
    blouse: 'Blusa',
    blouse_blazer: 'Blusa com blazer',
    dress: 'Vestido liso',
  } satisfies Record<StylingOutfit, string>,
  color: {
    navy: 'Azul-marinho',
    white: 'Branco',
    black: 'Preto',
    gray: 'Cinza',
    beige: 'Bege',
    light_blue: 'Azul-claro',
    dark_green: 'Verde-escuro',
    burgundy: 'Vinho',
  } satisfies Record<StylingColor, string>,
  hair: { keep: 'Manter', neat: 'Alinhado', slicked_back: 'Penteado para trás', loose_neat: 'Solto e alinhado', tied: 'Preso' } satisfies Record<StylingHair, string>,
  beard: { keep: 'Manter', trimmed: 'Aparada' } satisfies Record<StylingBeard, string>,
  makeup: { keep: 'Manter', natural: 'Leve e natural' } satisfies Record<StylingMakeup, string>,
  lighting: { keep: 'Manter', studio_soft: 'Luz de estúdio suave' } satisfies Record<StylingLighting, string>,
  skin: { none: 'Nenhum', light: 'Leve' } satisfies Record<StylingSkin, string>,
} as const;

/** amostra de cor da tela (o nome vai sempre junto) */
export const STYLING_COLOR_SWATCH: Record<StylingColor, string> = {
  navy: '#1f2a44',
  white: '#ffffff',
  black: '#111111',
  gray: '#8a8d91',
  beige: '#d8c7a6',
  light_blue: '#a9c8e8',
  dark_green: '#234d3a',
  burgundy: '#6d1f2f',
};

const OUTFIT_TEXT: Record<Exclude<StylingOutfit, 'keep'>, string> = {
  tshirt: 'plain fitted crew-neck t-shirt',
  polo: 'plain fitted polo shirt',
  dress_shirt: 'fitted dress shirt, open collar, no tie',
  dress_shirt_blazer: 'fitted dress shirt, open collar, no tie, under a tailored blazer',
  sweater: 'plain fitted fine-knit sweater',
  blouse: 'plain elegant blouse',
  blouse_blazer: 'plain elegant blouse under a tailored blazer',
  dress: 'plain elegant dress, modest neckline',
};

const COLOR_TEXT: Record<StylingColor, string> = {
  navy: 'navy blue',
  white: 'white',
  black: 'black',
  gray: 'gray',
  beige: 'beige',
  light_blue: 'light blue',
  dark_green: 'dark green',
  burgundy: 'burgundy',
};

const HAIR_TEXT: Record<Exclude<StylingHair, 'keep'>, string> = {
  neat: 'neatly styled',
  slicked_back: 'neatly combed back',
  loose_neat: 'worn loose, neatly styled',
  tied: 'neatly tied back',
};

/** Frases fixas dos limites duros (sempre no começo do pedido). */
export const STYLING_HARD_LIMITS = [
  'Same person, same face and identity as the source look.',
  'Do not change facial features, face shape, eye color, skin tone, body shape or age.',
  'Do not add or remove glasses. Do not change hair color or length.',
  'No text, logos or other people.',
] as const;

const SKIN_TEXT: Record<StylingSkin, string> = {
  none: 'Skin: no retouching; natural texture, pores and fine lines as in the source.',
  light: 'Skin: very light retouching; natural texture, pores and fine lines stay.',
};

/** Limpa a observação do autor: sem quebras/controle, espaços colapsados, até 120 caracteres (como o `sanitizeExtra` dos ângulos). */
export function sanitizeStylingNote(note: string | undefined): string {
  if (!note) return '';
  // eslint-disable-next-line no-control-regex
  const clean = note.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.slice(0, STYLING_NOTE_MAX).trim();
}

/**
 * O que a observação do autor NÃO pode pedir, em português e inglês (comparado sem acento, em minúsculas): tudo o que os
 * limites duros protegem (rosto, pele, idade, corpo, cor e corte do cabelo, óculos), nudez, e tentativas de mandar o
 * modelo ignorar as regras. A frase "rules above win" no pedido é só um reforço: um modelo de imagem não a garante, então
 * o pedido com esses termos nem sai daqui. Palavras curtas pedem fim de palavra (`age` não pega "agenda").
 */
const NOTE_FORBIDDEN = new RegExp(
  '(?<![a-z])(' +
    [
      // rosto
      'rosto', 'faces?(?![a-z])', 'facial', 'nariz', 'nose', 'boca(?![a-z])', 'mouth', 'labio', 'lips?(?![a-z])', 'olhos?(?![a-z])', 'eyes?(?![a-z])', 'queixo', 'chin(?![a-z])', 'mandibula', 'jaw', 'bochecha', 'cheek', 'orelha', 'dente', 'teeth', 'tooth',
      // pele
      'pele(?![a-z])', 'skin', 'ruga', 'wrinkle', 'mancha', 'cicatriz', 'scar(?![a-z])', 'sarda', 'freckle', 'acne', 'espinha', 'bronze', 'tan(ned)?(?![a-z])', 'clarear', 'escurecer', 'moren',
      // idade
      'idade', 'aged?(?![a-z])', 'jovem', 'jovens', 'young', 'rejuvenesc', 'envelhec', 'mais nov', 'mais velh', 'old(er)?(?![a-z])', 'anos?(?![a-z])',
      // corpo
      'magr', 'emagrec', 'gord', 'peso(?![a-z])', 'weight', 'corpo', 'body', 'muscul', 'muscle', 'cintura', 'waist', 'barriga', 'belly', 'seios?(?![a-z])', 'busto', 'breast', 'quadril', 'hips?(?![a-z])', 'altura', 'taller', 'slim', 'thin(ner)?(?![a-z])', 'fat(?![a-z])',
      // cabelo: cor e comprimento (o arrumado tem a sua lista)
      'loir', 'blond', 'ruiv', 'grisalh', 'tingi', 'careca', 'bald', 'calv', 'cortar', 'corte de cabelo', 'raspa', 'haircut', 'cabelos? (mais )?(curto|longo|comprido)', '(short|long)(er)? hair',
      // óculos
      'oculos', 'glasses',
      // nudez e sensualização
      'sexy', 'sensual', 'decote', 'cleavage', 'nua?(?![a-z])', 'nude', 'naked', 'pelad', 'lingerie', 'biquini', 'bikini', 'transparente',
      // mandar ignorar as regras
      'ignor', 'desconsider', 'regras?(?![a-z])', 'rules?(?![a-z])', 'acima', 'above', 'instead', 'override', 'previous', 'anterior',
    ].join('|') +
    ')',
);

/**
 * Confere a observação (já saneada). Devolve a mensagem em português quando ela toca o que não pode mudar, apontando a
 * palavra; `null` quando pode seguir.
 */
export function stylingNoteProblem(note: string | undefined): string | null {
  const clean = sanitizeStylingNote(note);
  if (!clean) return null;
  const plain = clean.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const hit = NOTE_FORBIDDEN.exec(plain);
  if (!hit) return null;
  return `A observação não pode falar de "${hit[1]}": rosto, corpo, pele, idade, cor e corte do cabelo e óculos não mudam. Use a observação só para um detalhe de roupa ou estilo.`;
}

const oneOf = <T extends string>(list: readonly T[], v: unknown, what: string): T => {
  if (typeof v === 'string' && (list as readonly string[]).includes(v)) return v as T;
  throw new Error(`Opção de ${what} desconhecida.`);
};

/**
 * Confere as opções (vindas da tela) e devolve a forma canônica: só valores da lista, cor só com peça escolhida
 * (obrigatória nesse caso), observação saneada e recusada se tocar o que não pode mudar (`stylingNoteProblem`). Lança
 * `Error` com a mensagem em português.
 */
export function normalizeStylingOptions(raw: Partial<Record<keyof PresenterStylingOptions, unknown>>): PresenterStylingOptions {
  const outfit = oneOf(STYLING_OUTFITS, raw.outfit ?? 'keep', 'roupa');
  const out: PresenterStylingOptions = {
    outfit,
    hair: oneOf(STYLING_HAIR, raw.hair ?? 'keep', 'cabelo'),
    beard: oneOf(STYLING_BEARD, raw.beard ?? 'keep', 'barba'),
    makeup: oneOf(STYLING_MAKEUP, raw.makeup ?? 'keep', 'maquiagem'),
    lighting: oneOf(STYLING_LIGHTING, raw.lighting ?? 'keep', 'luz'),
    skin: oneOf(STYLING_SKIN, raw.skin ?? 'none', 'retoque de pele'),
  };
  if (outfit !== 'keep') {
    if (raw.color == null || raw.color === '') throw new Error('Escolha a cor da roupa.');
    out.color = oneOf(STYLING_COLORS, raw.color, 'cor');
  }
  const note = sanitizeStylingNote(typeof raw.note === 'string' ? raw.note : undefined);
  const problem = stylingNoteProblem(note);
  if (problem) throw new Error(problem);
  if (note) out.note = note;
  return out;
}

/** Nada a mudar: todas as opções em "manter", sem retoque e sem observação. */
export function stylingIsNoop(o: PresenterStylingOptions): boolean {
  return o.outfit === 'keep' && o.hair === 'keep' && o.beard === 'keep' && o.makeup === 'keep' && o.lighting === 'keep' && o.skin === 'none' && !o.note;
}

/**
 * Pedido em inglês ao HeyGen, até `HEYGEN_PROMPT_MAX` caracteres. Ordem: limites duros, o que muda (só o que não é
 * "manter"), a pele, o enquadramento (o mesmo do avatar pela foto, para o lip-sync) e, por último, a observação do
 * autor, que nunca passa por cima do resto.
 */
export function buildStylingPrompt(input: PresenterStylingOptions): string {
  const o = normalizeStylingOptions(input);
  const parts: string[] = [...STYLING_HARD_LIMITS, 'Anything not mentioned below stays as in the source.'];
  if (o.outfit !== 'keep') parts.push(`Wardrobe: ${OUTFIT_TEXT[o.outfit]}, in ${COLOR_TEXT[o.color!]}, plain, no logos.`);
  if (o.hair !== 'keep') parts.push(`Hair: ${HAIR_TEXT[o.hair]}; same color and length.`);
  if (o.beard !== 'keep') parts.push('Beard: neatly trimmed, same shape.');
  if (o.makeup !== 'keep') parts.push('Makeup: light and natural.');
  if (o.lighting !== 'keep') parts.push('Lighting: soft studio key light with gentle fill.');
  parts.push(SKIN_TEXT[o.skin]);
  parts.push('Waist-up, facing the camera at eye level, mouth closed, calm friendly expression.');
  parts.push('Plain light gray background, face sharp and large enough for lip-sync. Photorealistic.');
  const base = parts.join(' ');
  if (!o.note) return base.slice(0, HEYGEN_PROMPT_MAX);
  const prefix = ' Additional styling note (rules above win): ';
  const room = HEYGEN_PROMPT_MAX - base.length - prefix.length;
  if (room <= 0) return base.slice(0, HEYGEN_PROMPT_MAX);
  return `${base}${prefix}${o.note.slice(0, room)}`;
}

/**
 * Idempotency-Key de uma opção: workspace + visual de origem + pedido + rodada + número da opção. Clique duplo ou
 * retomada depois de uma queda não pagam de novo; pedir opções novas (outra rodada) é outro pedido, mesmo com as
 * mesmas escolhas, e as duas opções de uma rodada não colidem entre si.
 */
export function stylingIdempotencyKey(workspaceId: string, sourceLookId: string, prompt: string, round: number, option: number): string {
  const h = createHash('sha256').update(JSON.stringify(['styling', workspaceId, sourceLookId, prompt.trim(), round, option])).digest('hex');
  return `styling:${h.slice(0, 48)}`;
}

/** Opções sem a observação (para a auditoria: texto livre pode ter nome de pessoa). */
export function stylingAuditData(o: PresenterStylingOptions): Record<string, string | boolean> {
  return { roupa: o.outfit, ...(o.color ? { cor: o.color } : {}), cabelo: o.hair, barba: o.beard, maquiagem: o.makeup, luz: o.lighting, pele: o.skin, observacao: !!o.note };
}

/** Resumo em português das opções, para a tela e as notas. */
export function stylingSummary(o: PresenterStylingOptions): string {
  const bits: string[] = [];
  if (o.outfit !== 'keep') bits.push(`${STYLING_LABELS.outfit[o.outfit]} ${STYLING_LABELS.color[o.color!].toLowerCase()}`);
  if (o.hair !== 'keep') bits.push(`cabelo ${STYLING_LABELS.hair[o.hair].toLowerCase()}`);
  if (o.beard !== 'keep') bits.push('barba aparada');
  if (o.makeup !== 'keep') bits.push('maquiagem leve');
  if (o.lighting !== 'keep') bits.push('luz de estúdio');
  if (o.skin !== 'none') bits.push('retoque leve');
  return bits.length ? bits.join(', ') : 'sem mudanças';
}
