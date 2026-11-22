import { z } from 'zod';
import { NodeIdSchema } from './nodes';
import { richTextToPlain } from './richtext';
import { CoursePodcastSchema } from './podcast';
import type { CourseDocument, Lesson } from './course';

/**
 * Mapa mental do curso. O esqueleto sai do próprio documento, sem IA e sem custo: raiz = título do curso,
 * nível 1 = módulos, nível 2 = aulas (com `lessonId`, para o clique levar à aula). O nível 3 são as ideias-chave
 * de cada aula, escritas pela tarefa de IA `mind_map` e guardadas no documento (`extras.mindMap`), para serem
 * congeladas em cada versão publicada. Curso sem ideias guardadas mostra só o esqueleto.
 *
 * O que fica guardado são as ideias por aula, não a árvore: renomear, mover ou acrescentar aulas não deixa o
 * mapa velho, porque a árvore é montada de novo a cada leitura (`mindMapOf`).
 */
export const MIND_MAP_MAX_DEPTH = 4;
export const MIND_MAP_MAX_NODES = 2000;
/** Ideias-chave por aula (a IA precisa devolver neste intervalo). */
export const MIND_MAP_IDEAS_MIN = 2;
export const MIND_MAP_IDEAS_MAX = 5;
/** Tamanho máximo de uma ideia-chave, em caracteres. */
export const MIND_MAP_IDEA_MAX_CHARS = 60;

export interface MindMapNode {
  id: string;
  label: string;
  /** aula que o nó abre (nós de aula e as ideias dela) */
  lessonId?: string;
  children: MindMapNode[];
}

export const MindMapNodeSchema: z.ZodType<MindMapNode> = z.lazy(() =>
  z.object({
    id: z.string().min(1).max(160),
    label: z.string().trim().min(1).max(160),
    lessonId: NodeIdSchema.optional(),
    children: z.array(MindMapNodeSchema).max(MIND_MAP_MAX_NODES),
  }),
);

function depthOf(n: MindMapNode): number {
  return 1 + (n.children.length ? Math.max(...n.children.map(depthOf)) : 0);
}

export function countMindMapNodes(n: MindMapNode): number {
  return 1 + n.children.reduce((a, c) => a + countMindMapNodes(c), 0);
}

/** Árvore inteira, com os limites de profundidade e de total de nós. */
export const MindMapSchema = MindMapNodeSchema.refine((n) => depthOf(n) <= MIND_MAP_MAX_DEPTH, { message: `o mapa mental tem no máximo ${MIND_MAP_MAX_DEPTH} níveis` }).refine(
  (n) => countMindMapNodes(n) <= MIND_MAP_MAX_NODES,
  { message: `o mapa mental tem no máximo ${MIND_MAP_MAX_NODES} nós` },
);

/** Ideias-chave de uma aula, como ficam guardadas no documento. */
export const MindMapLessonIdeasSchema = z.object({
  lessonId: NodeIdSchema,
  ideas: z.array(z.string().trim().min(1).max(MIND_MAP_IDEA_MAX_CHARS)).min(1).max(MIND_MAP_IDEAS_MAX),
});
export type MindMapLessonIdeas = z.infer<typeof MindMapLessonIdeasSchema>;

/** O que a tarefa `mind_map` grava no documento ao aplicar. */
export const CourseMindMapSchema = z.object({
  lessons: z.array(MindMapLessonIdeasSchema).max(1500).default([]),
  /** quando as ideias foram aplicadas (ISO) */
  updatedAt: z.string().max(40).optional(),
});
export type CourseMindMap = z.infer<typeof CourseMindMapSchema>;

/** Extras do curso (aditivo e opcional: documentos antigos ficam como estão). */
export const CourseExtrasSchema = z.object({
  mindMap: CourseMindMapSchema.optional(),
  /** podcast do curso (opcional e desligado por padrão; ver podcast.ts) */
  podcast: CoursePodcastSchema.optional(),
});
export type CourseExtras = z.infer<typeof CourseExtrasSchema>;

type MindMapDoc = Pick<CourseDocument, 'title' | 'modules'> & { extras?: CourseExtras };

/** Esqueleto determinístico: título, módulos com aulas e aulas. Módulos sem aulas ficam de fora. */
export function buildMindMapSkeleton(doc: Pick<CourseDocument, 'title' | 'modules'>): MindMapNode {
  return {
    id: 'raiz',
    label: doc.title,
    children: doc.modules
      .filter((m) => m.lessons.length > 0)
      .map((m) => ({
        id: `m:${m.id}`,
        label: m.title,
        children: m.lessons.map((l) => ({ id: `a:${l.id}`, label: l.title, lessonId: l.id, children: [] })),
      })),
  };
}

function normalizeIdea(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Pendura as ideias-chave nas aulas do esqueleto. Ideias de aulas que não existem mais são ignoradas; ideias
 * repetidas, vazias ou longas demais também. Para no limite de nós.
 */
export function mergeMindMapIdeas(skeleton: MindMapNode, ideasByLesson: ReadonlyMap<string, readonly string[]> | Readonly<Record<string, readonly string[]>>): MindMapNode {
  const get = (id: string): readonly string[] | undefined => (ideasByLesson instanceof Map ? ideasByLesson.get(id) : (ideasByLesson as Readonly<Record<string, readonly string[]>>)[id]);
  let budget = MIND_MAP_MAX_NODES - countMindMapNodes(skeleton);
  const visit = (n: MindMapNode): MindMapNode => {
    if (n.lessonId && n.id === `a:${n.lessonId}`) {
      const seen = new Set<string>();
      const ideas: MindMapNode[] = [];
      for (const raw of get(n.lessonId) ?? []) {
        const label = normalizeIdea(raw);
        const key = label.toLocaleLowerCase('pt-BR');
        if (!label || label.length > MIND_MAP_IDEA_MAX_CHARS || seen.has(key) || ideas.length >= MIND_MAP_IDEAS_MAX || budget <= 0) continue;
        seen.add(key);
        budget--;
        ideas.push({ id: `${n.id}:${ideas.length + 1}`, label, lessonId: n.lessonId, children: [] });
      }
      return { ...n, children: ideas };
    }
    return { ...n, children: n.children.map(visit) };
  };
  return visit(skeleton);
}

/** Ideias guardadas, indexadas por aula. */
export function mindMapIdeasOf(doc: { extras?: CourseExtras }): Map<string, string[]> {
  return new Map((doc.extras?.mindMap?.lessons ?? []).map((l) => [l.lessonId, l.ideas]));
}

/** true quando o curso já tem ideias-chave guardadas. */
export function hasMindMapIdeas(doc: { extras?: CourseExtras }): boolean {
  return (doc.extras?.mindMap?.lessons.length ?? 0) > 0;
}

/** O mapa do curso: o esqueleto com as ideias guardadas, ou só o esqueleto quando não há ideias. */
export function mindMapOf(doc: MindMapDoc): MindMapNode {
  const skeleton = buildMindMapSkeleton(doc);
  return hasMindMapIdeas(doc) ? mergeMindMapIdeas(skeleton, mindMapIdeasOf(doc)) : skeleton;
}

/** Grava as ideias no documento (substitui as anteriores); aulas que não existem mais são descartadas. */
export function withMindMapIdeas<T extends MindMapDoc>(doc: T, lessons: readonly MindMapLessonIdeas[], updatedAt = new Date().toISOString()): T {
  const ids = new Set(doc.modules.flatMap((m) => m.lessons.map((l) => l.id)));
  const kept = lessons.filter((l) => ids.has(l.lessonId)).map((l) => ({ lessonId: l.lessonId, ideas: [...l.ideas] }));
  return { ...doc, extras: { ...(doc.extras ?? {}), mindMap: { lessons: kept, updatedAt } } };
}

/**
 * Lista de tópicos em texto (dois espaços por nível e "- " em cada item), para leitores de tela, para a página
 * de impressão e para quem prefere ler.
 */
export function mindMapOutline(map: MindMapNode): string {
  const lines: string[] = [];
  const walk = (n: MindMapNode, level: number) => {
    lines.push(`${'  '.repeat(level)}- ${n.label}`);
    for (const c of n.children) walk(c, level + 1);
  };
  walk(map, 0);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* Texto corrido de uma aula                                           */
/* ------------------------------------------------------------------ */

/** Texto falado de um nó: a narração própria, senão o texto do bloco (cena, conteúdo, consequência, pergunta). */
export function spokenTextOfNode(node: Record<string, unknown> & { type: string }): string {
  const n = node as { type: string; body?: unknown; prompt?: unknown; narration?: unknown };
  const nodeText = n.type === 'scenario' || n.type === 'content' || n.type === 'consequence' ? richTextToPlain(n.body as never) : n.type === 'choice' ? richTextToPlain(n.prompt as never) : '';
  return typeof n.narration === 'string' && n.narration.trim() ? n.narration : nodeText;
}

/**
 * Texto corrido de uma aula, na ordem das cenas: o que é falado em cada cena e o resumo final ("O que você
 * levou"). É a matéria-prima das ideias-chave do mapa mental.
 */
export function lessonPlainText(lesson: Pick<Lesson, 'graph'>): string {
  const parts: string[] = [];
  for (const node of lesson.graph.nodes) {
    const text = node.type === 'end' ? richTextToPlain(node.summary) : spokenTextOfNode(node as never);
    const clean = text.replace(/[ \t]+/g, ' ').trim();
    if (clean) parts.push(clean);
  }
  return parts.join('\n\n');
}
