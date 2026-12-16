import { describe, expect, it } from "vitest";
import { formatUtcClock } from "../src/common/time.js";
import { capabilityLabel, splitByUsageLimit, usageLimitKey, usageLimitReason } from "../src/jobs/scheduling.js";

describe("Usage limit: time and display name", () => {
  const now = new Date("2026-12-08T10:00:00Z");

  it("formats the time in UTC, on a different day with the date", () => {
    expect(formatUtcClock(new Date("2026-12-08T15:04:00Z"), now)).toBe("15:04 UTC");
    expect(formatUtcClock(new Date("2026-12-08T09:05:00Z"), now)).toBe("09:05 UTC");
    expect(formatUtcClock(new Date("2026-12-09T15:04:00Z"), now)).toBe("12/9 15:04 UTC");
  });

  it("names the capabilities", () => {
    expect(capabilityLabel("claude")).toBe("Claude");
    expect(capabilityLabel("codex")).toBe("Codex");
    expect(capabilityLabel("gemini")).toBe("gemini");
    expect(usageLimitReason("codex", "15:04 UTC")).toBe("Waiting for usage allowance (Codex) until approx. 15:04 UTC");
  });
});

describe("splitByUsageLimit", () => {
  const a = { hostId: "host-a" };
  const b = { hostId: "host-b" };
  const soon = new Date("2026-12-08T11:00:00Z");
  const later = new Date("2026-12-08T12:00:00Z");

  it("lets runners without a limit through", () => {
    const limits = new Map([[usageLimitKey("host-a", "claude"), soon]]);
    expect(splitByUsageLimit([a, b], "claude", limits)).toEqual({ usable: [b], resetsAt: undefined });
    // A limit for another capability does not interfere.
    expect(splitByUsageLimit([a], "codex", limits)).toEqual({ usable: [a], resetsAt: undefined });
  });

  it("names the earliest time when all allowed runners are limited", () => {
    const limits = new Map([
      [usageLimitKey("host-a", "claude"), later],
      [usageLimitKey("host-b", "claude"), soon],
    ]);
    expect(splitByUsageLimit([a, b], "claude", limits)).toEqual({ usable: [], resetsAt: soon });
  });

  it("reports no limit without allowed runners", () => {
    expect(splitByUsageLimit([], "claude", new Map())).toEqual({ usable: [], resetsAt: undefined });
  });
});
