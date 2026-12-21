import { describe, expect, it } from "vitest";
import { cacheWarmMs, type ResumeFacts, shouldResume } from "../src/harness/should-resume.js";

const NOW = new Date("2026-12-21T12:00:00Z");
const minutesAgo = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);

function facts(overrides: Partial<ResumeFacts> = {}): ResumeFacts {
  return { contextTokens: 200_000, maxColdTokens: 60_000, finishedAt: minutesAgo(120), now: NOW, capability: "claude", onProvider: false, ...overrides };
}

describe("shouldResume", () => {
  it("resumes small, unknown or unlimited conversations", () => {
    expect(shouldResume(facts({ contextTokens: null }))).toBe(true);
    expect(shouldResume(facts({ contextTokens: 60_000 }))).toBe(true);
    expect(shouldResume(facts({ maxColdTokens: null }))).toBe(true);
    expect(shouldResume(facts({ contextTokens: 60_001 }))).toBe(false);
  });

  it("resumes a large conversation only while its cache is warm", () => {
    for (const [capability, onProvider, minutes] of [["claude", false, 55], ["claude", true, 4], ["codex", false, 25], ["codex", true, 25]] as const) {
      expect(cacheWarmMs(capability, onProvider)).toBe(minutes * 60_000);
      expect(shouldResume(facts({ capability, onProvider, finishedAt: minutesAgo(minutes - 1) }))).toBe(true);
      expect(shouldResume(facts({ capability, onProvider, finishedAt: minutesAgo(minutes) }))).toBe(false);
    }
    expect(shouldResume(facts({ finishedAt: null }))).toBe(false);
  });
});
