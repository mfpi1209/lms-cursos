import { allLessons, richTextToPlain, type AnyNode, type CourseDocument } from '@lms/course-schema';

/*
 * "Opinião dos alunos sobre os vídeos" (painel do curso no estúdio): junta as contagens do banco
 * (`videoReactions.courseReactionSummary`) com a versão publicada mais recente (títulos e cenas que ainda existem).
 * Puro e serializável: roda no servidor, o cartão só desenha e ordena.
 *
 * Grupo mínimo: por decisão do dono do produto (22/11/2026), os números aparecem SEMPRE, a partir da primeira
 * opinião (`OPINION_MIN_GROUP = 1`), como no YouTube. A primeira versão escondia cenas com menos de 10 opiniões,
 * seguindo a regra de métricas agrupadas do registro de operações (linha 11). Consequência assumida: numa turma
 * pequena, quem vê o painel pode deduzir de quem é a opinião. Continua valendo: nenhum nome ou id de quem reagiu
 * chega aqui. Para voltar a esconder, basta subir este número; a lógica de "poucas opiniões" continua abaixo.
 */

export const OPINION_MIN_GROUP = 1;

/** Contagens agrupadas, como saem do banco (ver `CourseReactionSummary` em `@lms/db`). */
export interface ReactionSummaryInput {
  scenes: Array<{ lessonId: string; nodeId: string; sceneHash: string | null; up: number; down: number }>;
  reactors: number;
  removedReactors: number;
}

export interface OpinionRow {
  key: string;
  lessonId: string;
  lessonTitle: string;
  /** posição da aula no curso (0, 1, 2…) e da cena na aula, para a ordem "como no curso" */
  lessonIndex: number;
  sceneIndex: number;
  nodeId: string;
  /** título da cena ou o começo da fala */
  sceneLabel: string;
  /** `null` quando há poucas opiniões (abaixo do grupo mínimo) */
  up: number | null;
  down: number | null;
  /** gostei ÷ (gostei + não gostei), em %, arredondado */
  approval: number | null;
  few: boolean;
  /** há opiniões dadas a uma gravação anterior da cena (o vídeo foi regravado depois) */
  olderRecording: boolean;
}

export interface OpinionTotals {
  up: number;
  down: number;
  approval: number;
}

export interface VideoOpinions {
  /** `true` = ninguém opinou ainda */
  empty: boolean;
  /** totais do curso (só das linhas que passam do mínimo); `null` enquanto não há números para mostrar */
  totals: OpinionTotals | null;
  rows: OpinionRow[];
  /** cenas que não estão mais no curso, somadas; `null` se não há opinião nelas */
  removed: { up: number | null; down: number | null; approval: number | null; few: boolean } | null;
  /** cenas com poucas opiniões (fora dos totais) */
  fewScenes: number;
  minGroup: number;
}

const approvalOf = (up: number, down: number) => (up + down > 0 ? Math.round((up / (up + down)) * 100) : 0);

/** Mesma regra do player (`videoMediaOf`): cena, conteúdo, decisão ou retorno com vídeo. */
function videoOf(node: AnyNode): { sceneHash: string | null } | null {
  if (node.type !== 'scenario' && node.type !== 'content' && node.type !== 'choice' && node.type !== 'consequence') return null;
  const m = node.media;
  return m?.kind === 'video' && m.assetId ? { sceneHash: m.generatedFrom?.sceneHash ?? null } : null;
}

function excerpt(text: string, max = 80): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** Como a cena aparece na tabela: o título; sem título, o começo da fala; sem fala, o começo do texto. */
export function sceneLabelOf(node: AnyNode): string {
  if (node.title?.trim()) return node.title.trim();
  const narration = 'narration' in node && typeof node.narration === 'string' ? node.narration : '';
  if (narration.trim()) return `“${excerpt(narration)}”`;
  const body = node.type === 'choice' ? node.prompt : 'body' in node ? (node.body as Parameters<typeof richTextToPlain>[0]) : undefined;
  const plain = body ? richTextToPlain(body) : '';
  return plain.trim() ? excerpt(plain) : node.id;
}

/** Cenas com vídeo da versão atual (chave aula + cena), com o hash da gravação de agora. */
export function liveVideoScenes(doc: CourseDocument | null): Array<{ lessonId: string; nodeId: string }> {
  if (!doc) return [];
  return allLessons(doc).flatMap((l) => l.graph.nodes.filter((n) => !!videoOf(n)).map((n) => ({ lessonId: l.id, nodeId: n.id })));
}

export function summarizeVideoOpinions(summary: ReactionSummaryInput, doc: CourseDocument | null, minGroup = OPINION_MIN_GROUP): VideoOpinions {
  const total = summary.scenes.reduce((s, r) => s + r.up + r.down, 0);
  const live = new Map<string, { lessonId: string; lessonTitle: string; lessonIndex: number; sceneIndex: number; node: AnyNode; sceneHash: string | null }>();
  if (doc) {
    allLessons(doc).forEach((l, li) => {
      l.graph.nodes.forEach((n, ni) => {
        const v = videoOf(n);
        if (v) live.set(`${l.id}\u0000${n.id}`, { lessonId: l.id, lessonTitle: l.title, lessonIndex: li, sceneIndex: ni, node: n, sceneHash: v.sceneHash });
      });
    });
  }

  const grouped = new Map<string, { up: number; down: number; older: boolean }>();
  let removedUp = 0;
  let removedDown = 0;
  for (const r of summary.scenes) {
    const key = `${r.lessonId}\u0000${r.nodeId}`;
    const scene = live.get(key);
    if (!scene) {
      removedUp += r.up;
      removedDown += r.down;
      continue;
    }
    const g = grouped.get(key) ?? { up: 0, down: 0, older: false };
    g.up += r.up;
    g.down += r.down;
    if (r.up + r.down > 0 && r.sceneHash !== scene.sceneHash) g.older = true;
    grouped.set(key, g);
  }

  const rows: OpinionRow[] = [];
  for (const [key, g] of grouped) {
    const scene = live.get(key)!;
    // uma opinião por pessoa por cena: a soma da cena é o número de pessoas
    const few = g.up + g.down < minGroup;
    rows.push({
      key,
      lessonId: scene.lessonId,
      lessonTitle: scene.lessonTitle,
      lessonIndex: scene.lessonIndex,
      sceneIndex: scene.sceneIndex,
      nodeId: scene.node.id,
      sceneLabel: sceneLabelOf(scene.node),
      up: few ? null : g.up,
      down: few ? null : g.down,
      approval: few ? null : approvalOf(g.up, g.down),
      few,
      olderRecording: g.older,
    });
  }

  const removedAny = removedUp + removedDown > 0;
  const removedFew = summary.removedReactors < minGroup;
  const removed = removedAny ? { up: removedFew ? null : removedUp, down: removedFew ? null : removedDown, approval: removedFew ? null : approvalOf(removedUp, removedDown), few: removedFew } : null;

  let up = 0;
  let down = 0;
  for (const r of rows) {
    up += r.up ?? 0;
    down += r.down ?? 0;
  }
  if (removed && !removed.few) {
    up += removed.up!;
    down += removed.down!;
  }
  const totals = summary.reactors >= minGroup && up + down > 0 ? { up, down, approval: approvalOf(up, down) } : null;

  return { empty: total === 0, totals, rows: sortOpinionRows(rows, 'down', 'desc'), removed, fewScenes: rows.filter((r) => r.few).length, minGroup };
}

export type OpinionSortKey = 'course' | 'up' | 'down' | 'approval';
export type SortDir = 'asc' | 'desc';

/**
 * Ordena a tabela. Linhas com poucas opiniões ficam sempre no fim (não têm número para comparar), na ordem do
 * curso. Empate: ordem do curso. O padrão do painel é "mais não gostei primeiro".
 */
export function sortOpinionRows(rows: readonly OpinionRow[], key: OpinionSortKey, dir: SortDir): OpinionRow[] {
  const courseOrder = (a: OpinionRow, b: OpinionRow) => a.lessonIndex - b.lessonIndex || a.sceneIndex - b.sceneIndex;
  const sign = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === 'course') return sign * courseOrder(a, b);
    if (a.few !== b.few) return a.few ? 1 : -1;
    if (a.few && b.few) return courseOrder(a, b);
    const va = a[key] ?? 0;
    const vb = b[key] ?? 0;
    return va !== vb ? sign * (va - vb) : courseOrder(a, b);
  });
}
