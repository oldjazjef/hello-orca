/** The usual constant of reciprocal rank fusion: damps the difference between the first places. */
export const RRF_K = 60;

/**
 * Reciprocal rank fusion of several ranked ID lists: each list adds 1/(k + rank) to an ID. Highest first; equal scores
 * keep the order in which the IDs were first seen (so the first list wins a tie). Pure and deterministic.
 */
export function reciprocalRankFusion(lists: readonly (readonly string[])[], k: number = RRF_K): { id: string; score: number }[] {
  const scores = new Map<string, number>();
  for (const list of lists) {
    new Set(list).forEach((id) => {
      const rank = list.indexOf(id) + 1;
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank));
    });
  }
  return [...scores].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}
