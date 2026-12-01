/*
 * Regras puras do "joinha" do aluno nos vídeos (gostei / não gostei). Um exclui o outro; clicar de novo no marcado
 * desmarca. O player mostra a resposta na hora e volta atrás se o servidor recusar.
 */

export type VideoReaction = 'up' | 'down';

/** O que fica valendo depois de um clique em `clicked`, partindo de `current`. */
export function nextReaction(current: VideoReaction | null, clicked: VideoReaction): VideoReaction | null {
  return current === clicked ? null : clicked;
}

/** Marcações da aula (por cena) a partir da lista do servidor, que traz o curso inteiro. */
export function reactionsForLesson(list: ReadonlyArray<{ lessonId: string; nodeId: string; value: VideoReaction }>, lessonId: string): Record<string, VideoReaction> {
  const out: Record<string, VideoReaction> = {};
  for (const r of list) if (r.lessonId === lessonId) out[r.nodeId] = r.value;
  return out;
}

/**
 * Resposta do servidor a um clique. Vale só se for a do clique MAIS RECENTE desta cena (cliques rápidos: o último
 * manda). Recusa: volta ao que valia antes do clique.
 */
export function settleReaction(
  state: Record<string, VideoReaction>,
  input: { nodeId: string; seq: number; latestSeq: number; ok: boolean; previous: VideoReaction | null; confirmed?: VideoReaction | null },
): Record<string, VideoReaction> {
  if (input.seq !== input.latestSeq) return state;
  const value = input.ok ? (input.confirmed ?? null) : input.previous;
  const next = { ...state };
  if (value) next[input.nodeId] = value;
  else delete next[input.nodeId];
  return next;
}
