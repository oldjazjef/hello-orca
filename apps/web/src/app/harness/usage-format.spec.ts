import type { JobUsage } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { formatUsage, sumUsage } from "./usage-format";

const usage = (overrides: Partial<JobUsage> = {}): JobUsage => ({ costUsd: 0.42, inputTokens: 2_000, outputTokens: 3_210, cacheTokens: 118_000, cacheWriteTokens: 8_000, contextTokens: null, ...overrides });

describe("usage text", () => {
  it("names the share read from the cache and what was written", () => {
    expect(formatUsage(usage())).toBe("$0.42 · 120,000 tokens in (92% from cache, 8,000 written to cache), 3,210 out");
  });

  it("keeps the short text without the split", () => {
    expect(formatUsage(usage({ cacheWriteTokens: null }))).toBe("$0.42 · 120,000 tokens in, 3,210 out");
  });

  it("knows the split of a sum only if every job with cache tokens has it", () => {
    expect(sumUsage([usage(), usage({ cacheTokens: 0, cacheWriteTokens: null })])?.cacheWriteTokens).toBe(8_000);
    expect(sumUsage([usage(), usage({ cacheWriteTokens: null })])?.cacheWriteTokens).toBeNull();
    expect(sumUsage([usage({ cacheTokens: 0, cacheWriteTokens: null })])?.cacheWriteTokens).toBeNull();
  });
});
