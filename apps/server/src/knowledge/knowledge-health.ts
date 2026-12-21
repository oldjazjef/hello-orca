import { type KnowledgeHealthComponent, KnowledgeHealthComponentName, type KnowledgeHealthCounts } from "@orca/protocol";

// The knowledge health score (stage 4): a pure function of a few counts, documented in docs/knowledge.md.

/** Weights of the parts; a part that does not apply leaves its weight out. */
export const HEALTH_WEIGHTS: Readonly<Record<KnowledgeHealthComponentName, number>> = {
  review: 25,
  freshness: 20,
  consistency: 15,
  currency: 15,
  completeness: 15,
  coverage: 10,
};

function share(part: number, whole: number): number | null {
  return whole <= 0 ? null : Math.min(1, Math.max(0, part / whole));
}

/** The complement of a share; `null` stays `null`. */
function without(part: number, whole: number): number | null {
  const value = share(part, whole);
  return value === null ? null : 1 - value;
}

export function healthComponents(counts: KnowledgeHealthCounts): KnowledgeHealthComponent[] {
  const current = counts.approved + counts.proposed;
  const values: Record<KnowledgeHealthComponentName, number | null> = {
    review: share(counts.approved, current),
    freshness: without(counts.outdated, counts.entries),
    // One contradiction puts two entries in doubt.
    consistency: without(2 * counts.contradictions, counts.entries),
    currency: without(counts.stale, current),
    completeness: without(counts.gaps, current),
    coverage: share(counts.coveredRequirements, counts.requirements),
  };
  return KnowledgeHealthComponentName.options.map((name) => ({ name, weight: HEALTH_WEIGHTS[name], value: values[name] }));
}

/** 0 to 100: the weighted mean of the parts that apply; `null` when there are no entries. */
export function healthScore(counts: KnowledgeHealthCounts): number | null {
  if (counts.entries === 0) {
    return null;
  }
  const parts = healthComponents(counts).filter((part): part is KnowledgeHealthComponent & { value: number } => part.value !== null);
  const weight = parts.reduce((sum, part) => sum + part.weight, 0);
  return weight === 0 ? null : Math.round((100 * parts.reduce((sum, part) => sum + part.weight * part.value, 0)) / weight);
}
