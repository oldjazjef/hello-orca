import type { JobUsage } from "@orca/protocol";
import { formatNumber, t } from "../i18n/i18n";

/** Cost in US dollars, two decimals (three below one cent): "$0.42". */
export function formatCost(costUsd: number): string {
  return `$${costUsd < 0.01 && costUsd > 0 ? costUsd.toFixed(3) : costUsd.toFixed(2)}`;
}

/**
 * Usage of a job for humans: "$0.42 · 12,345 tokens in, 3,210 out", with a known split of the cache tokens
 * "… tokens in (92% from cache, 8,000 written to cache), …". Without costs (Codex) only the tokens.
 */
export function formatUsage(usage: JobUsage): string {
  const allInput = usage.inputTokens + usage.cacheTokens;
  const params = { input: formatNumber(allInput), output: formatNumber(usage.outputTokens) };
  const written = usage.cacheWriteTokens;
  const tokens =
    written === null
      ? t("harness.usage.tokens", params)
      : t("harness.usage.tokensCached", { ...params, percent: allInput === 0 ? 0 : Math.round((Math.max(0, usage.cacheTokens - written) / allInput) * 100), written: formatNumber(written) });
  return usage.costUsd === null ? tokens : `${formatCost(usage.costUsd)} · ${tokens}`;
}

/** Tokens written to the cache over several jobs; `null` unless every job with cache tokens reported them. */
function sumCacheWrites(usages: readonly JobUsage[]): number | null {
  const complete = usages.every((usage) => usage.cacheTokens === 0 || usage.cacheWriteTokens !== null);
  return complete && usages.some((usage) => usage.cacheWriteTokens !== null) ? usages.reduce((sum, usage) => sum + (usage.cacheWriteTokens ?? 0), 0) : null;
}

/** Sum of the usage of several jobs (e.g. of a project); `undefined` if no job reported anything. */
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
    cacheWriteTokens: sumCacheWrites(reported),
    // The size of a conversation has no meaning across jobs.
    contextTokens: null,
  };
}
