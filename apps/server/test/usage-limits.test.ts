import { describe, expect, it } from "vitest";
import { formatUtcClock } from "../src/common/time.js";
import { capabilityLabel, splitByUsageLimit, usageLimitKey, usageLimitReason } from "../src/jobs/scheduling.js";

describe("Nutzungslimit: Uhrzeit und Anzeigename", () => {
  const now = new Date("2026-12-08T10:00:00Z");

  it("formatiert die Uhrzeit in UTC, an einem anderen Tag mit Datum", () => {
    expect(formatUtcClock(new Date("2026-12-08T15:04:00Z"), now)).toBe("15:04 UTC");
    expect(formatUtcClock(new Date("2026-12-08T09:05:00Z"), now)).toBe("09:05 UTC");
    expect(formatUtcClock(new Date("2026-12-09T15:04:00Z"), now)).toBe("9.12. 15:04 UTC");
  });

  it("benennt die Capabilities", () => {
    expect(capabilityLabel("claude")).toBe("Claude");
    expect(capabilityLabel("codex")).toBe("Codex");
    expect(capabilityLabel("gemini")).toBe("gemini");
    expect(usageLimitReason("codex", "15:04 UTC")).toBe("Wartet auf Nutzungsvolumen (Codex) bis ca. 15:04 UTC");
  });
});

describe("splitByUsageLimit", () => {
  const a = { hostId: "host-a" };
  const b = { hostId: "host-b" };
  const soon = new Date("2026-12-08T11:00:00Z");
  const later = new Date("2026-12-08T12:00:00Z");

  it("lässt Runner ohne Limit durch", () => {
    const limits = new Map([[usageLimitKey("host-a", "claude"), soon]]);
    expect(splitByUsageLimit([a, b], "claude", limits)).toEqual({ usable: [b], resetsAt: undefined });
    // Ein Limit für eine andere Capability stört nicht.
    expect(splitByUsageLimit([a], "codex", limits)).toEqual({ usable: [a], resetsAt: undefined });
  });

  it("nennt den frühesten Zeitpunkt, wenn alle erlaubten Runner begrenzt sind", () => {
    const limits = new Map([
      [usageLimitKey("host-a", "claude"), later],
      [usageLimitKey("host-b", "claude"), soon],
    ]);
    expect(splitByUsageLimit([a, b], "claude", limits)).toEqual({ usable: [], resetsAt: soon });
  });

  it("meldet ohne erlaubte Runner kein Limit", () => {
    expect(splitByUsageLimit([], "claude", new Map())).toEqual({ usable: [], resetsAt: undefined });
  });
});
