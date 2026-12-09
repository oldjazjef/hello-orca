import { describe, expect, it } from "vitest";
import { expandVariableRefs, HARNESS_PLUGINS, isEnvReference, isReservedEnvName, parseHarnessState, ScheduleEntry } from "@orca/protocol";
import { dueSlot, zonedParts } from "../src/harness/schedule-slots.js";

const entry = (repeat: ScheduleEntry["repeat"], timezone = "Europe/Zurich"): ScheduleEntry =>
  ScheduleEntry.parse({ id: "x", title: "T", instruction: "Tu was", target: "coder", repeat, timezone });

describe("Harness-Protokoll", () => {
  it("kennt alle elf Plugins mit Standard", () => {
    expect(HARNESS_PLUGINS.map((plugin) => plugin.id).sort()).toEqual(
      ["board", "browser", "environment", "mcp-servers", "memory", "sandbox", "schedule", "scratchpad", "session", "usage", "verify"],
    );
    expect(HARNESS_PLUGINS.filter((plugin) => plugin.defaultEnabled).map((plugin) => plugin.id).sort()).toEqual(["board", "browser", "scratchpad", "session", "usage"]);
  });

  it("prüft Konfigurationen und sperrt reservierte Variablen", () => {
    expect(parseHarnessState("verify", true, { command: "pnpm test", maxRepairRounds: 9 }).ok).toBe(false);
    expect(parseHarnessState("verify", true, { command: "pnpm test", maxRepairRounds: 2 }).ok).toBe(true);
    expect(isReservedEnvName("PATH")).toBe(true);
    expect(isReservedEnvName("MEIN_TOKEN")).toBe(false);
  });

  it("ersetzt Variablenverweise, unbekannte bleiben leer", () => {
    expect(expandVariableRefs("a=${A} b=${B}", new Map([["A", "1"]]))).toBe("a=1 b=");
  });
});

describe("Zeitfenster geplanter Jobs", () => {
  const winter = new Date("2026-12-09T08:30:00Z"); // 09:30 in Zürich, Mittwoch

  it("rechnet in die Zeitzone des Eintrags um", () => {
    expect(zonedParts(winter, "Europe/Zurich")).toEqual({ date: "2026-12-09", hour: 9, minute: 30, weekday: 3 });
    expect(zonedParts(winter, "America/New_York").hour).toBe(3);
  });

  it("ist täglich erst ab der Uhrzeit fällig und liefert je Tag einen Schlüssel", () => {
    expect(dueSlot(entry({ every: "day", hour: 9, minute: 0 }), winter)).toBe("2026-12-09");
    expect(dueSlot(entry({ every: "day", hour: 10, minute: 0 }), winter)).toBeUndefined();
  });

  it("ist stündlich ab der Minute fällig, wöchentlich nur am Wochentag", () => {
    expect(dueSlot(entry({ every: "hour", minute: 15 }), winter)).toBe("2026-12-09T09");
    expect(dueSlot(entry({ every: "hour", minute: 45 }), winter)).toBeUndefined();
    expect(dueSlot(entry({ every: "week", weekday: 3, hour: 9, minute: 0 }), winter)).toBe("2026-12-09");
    expect(dueSlot(entry({ every: "week", weekday: 1, hour: 9, minute: 0 }), winter)).toBeUndefined();
  });
});

describe("isEnvReference", () => {
  it("erkennt reine ${NAME}-Verweise und hält feste Werte für Geheimnisse", () => {
    expect(isEnvReference("${SENTRY_TOKEN}")).toBe(true);
    expect(isEnvReference("${A}${B}")).toBe(true);
    expect(isEnvReference("sntrys_abc")).toBe(false);
    expect(isEnvReference("Bearer ${TOKEN}")).toBe(false);
    expect(isEnvReference("${}")).toBe(false);
    expect(isEnvReference("")).toBe(false);
  });
});
