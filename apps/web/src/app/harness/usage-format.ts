import type { JobUsage } from "@orca/protocol";

const NUMBERS = new Intl.NumberFormat("de-CH");

/** Kosten in US-Dollar, zwei Stellen (unter einem Cent drei): «$0.42». */
export function formatCost(costUsd: number): string {
  return `$${costUsd < 0.01 && costUsd > 0 ? costUsd.toFixed(3) : costUsd.toFixed(2)}`;
}

/** Verbrauch eines Jobs für Menschen: «$0.42 · 12’345 Tokens ein, 3’210 aus». Ohne Kosten (Codex) nur die Tokens. */
export function formatUsage(usage: JobUsage): string {
  const tokens = `${NUMBERS.format(usage.inputTokens + usage.cacheTokens)} Tokens ein, ${NUMBERS.format(usage.outputTokens)} aus`;
  return usage.costUsd === null ? tokens : `${formatCost(usage.costUsd)} · ${tokens}`;
}

/** Summe der Verbräuche mehrerer Jobs (z. B. eines Projekts); `undefined`, wenn kein Job etwas gemeldet hat. */
export function sumUsage(usages: readonly (JobUsage | null)[]): JobUsage | undefined {
  const reported = usages.filter((usage): usage is JobUsage => usage !== null);
  if (reported.length === 0) {
    return undefined;
  }
  const costs = reported.map((usage) => usage.costUsd).filter((cost): cost is number => cost !== null);
  return {
    costUsd: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
    inputTokens: reported.reduce((sum, usage) => sum + usage.inputTokens, 0),
    outputTokens: reported.reduce((sum, usage) => sum + usage.outputTokens, 0),
    cacheTokens: reported.reduce((sum, usage) => sum + usage.cacheTokens, 0),
  };
}
