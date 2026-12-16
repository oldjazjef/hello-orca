import type { JobUsage } from "@orca/protocol";
import { formatNumber, t } from "../i18n/i18n";

/** Cost in US dollars, two decimals (three below one cent): "$0.42". */
export function formatCost(costUsd: number): string {
  return `$${costUsd < 0.01 && costUsd > 0 ? costUsd.toFixed(3) : costUsd.toFixed(2)}`;
}

/** Usage of a job for humans: "$0.42 · 12,345 tokens in, 3,210 out". Without costs (Codex) only the tokens. */
export function formatUsage(usage: JobUsage): string {
  const tokens = t("harness.usage.tokens", { input: formatNumber(usage.inputTokens + usage.cacheTokens), output: formatNumber(usage.outputTokens) });
  return usage.costUsd === null ? tokens : `${formatCost(usage.costUsd)} · ${tokens}`;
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
  };
}
