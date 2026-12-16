import { describe, expect, it } from "vitest";
import { chainLimitReached } from "../src/jobs/chain-guard.js";

const LIMITS = { maxJobs: 25, maxRuntimeMinutes: 360, maxCostUsd: 10, maxTokens: 1_000_000 };
const FRESH = { jobs: 1, runtimeMinutes: 0, costUsd: 0, tokens: 0 };

describe("Loop protection: chain limits", () => {
  it("lets a chain run below all limits", () => {
    expect(chainLimitReached({ jobs: 25, runtimeMinutes: 359, costUsd: 9.99, tokens: 999_999 }, LIMITS, 0)).toBeUndefined();
  });

  it("names the first limit reached", () => {
    expect(chainLimitReached({ ...FRESH, jobs: 26 }, LIMITS, 0)).toBe("25 jobs");
    expect(chainLimitReached({ ...FRESH, runtimeMinutes: 360 }, LIMITS, 0)).toBe("6 h run time");
    expect(chainLimitReached({ ...FRESH, costUsd: 10 }, LIMITS, 0)).toBe("$10.00 costs");
    expect(chainLimitReached({ ...FRESH, tokens: 1_000_000 }, LIMITS, 0)).toBe("1,000,000 tokens");
  });

  it("applies the limits once more per human continuation and ignores switched-off limits", () => {
    expect(chainLimitReached({ ...FRESH, jobs: 26 }, LIMITS, 1)).toBeUndefined();
    expect(chainLimitReached({ ...FRESH, jobs: 51 }, LIMITS, 1)).toBe("50 jobs");
    expect(chainLimitReached({ jobs: 1000, runtimeMinutes: 1e6, costUsd: 1e6, tokens: 1e12 }, { maxJobs: null, maxRuntimeMinutes: null, maxCostUsd: null, maxTokens: null }, 0)).toBeUndefined();
  });
});
