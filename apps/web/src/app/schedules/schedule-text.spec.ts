import { setLocale } from "../i18n/i18n";
import { describeTrigger, repeatModelOf, triggerOf, untilText } from "./schedule-text";

describe("schedule texts", () => {
  beforeEach(() => {
    setLocale("en");
  });

  it("recognises the presets in cron expressions and builds them back", () => {
    const cases = ["0 3 * * *", "30 7 * * 1-5", "15 * * * *", "0 9 * * 1", "0 4 1 * *"];
    for (const expression of cases) {
      expect(triggerOf(repeatModelOf({ kind: "cron", expression }))).toEqual({ kind: "cron", expression });
    }
    expect(repeatModelOf({ kind: "cron", expression: "0 9 * * 1" }).mode).toBe("weekly");
    expect(repeatModelOf({ kind: "cron", expression: "*/30 9-17 * * 1-5" })).toMatchObject({ mode: "cron", cron: "*/30 9-17 * * 1-5" });
    expect(triggerOf(repeatModelOf({ kind: "interval", minutes: 120 }))).toEqual({ kind: "interval", minutes: 120 });
    expect(repeatModelOf({ kind: "interval", minutes: 45 })).toMatchObject({ mode: "interval", intervalValue: 45, intervalUnit: "minutes" });
  });

  it("describes triggers in the active language", () => {
    expect(describeTrigger({ kind: "cron", expression: "0 3 * * *" })).toBe("Daily at 03:00");
    expect(describeTrigger({ kind: "cron", expression: "30 7 * * 1-5" })).toBe("Weekdays at 07:30");
    expect(describeTrigger({ kind: "cron", expression: "0 9 * * 1" })).toBe("Every Monday at 09:00");
    expect(describeTrigger({ kind: "interval", minutes: 60 })).toBe("Every hour");
    expect(describeTrigger({ kind: "cron", expression: "*/30 9-17 * * 1-5" })).toBe("Cron */30 9-17 * * 1-5");
    setLocale("de");
    expect(describeTrigger({ kind: "cron", expression: "0 3 * * *" })).toBe("Täglich um 03:00");
    expect(describeTrigger({ kind: "interval", minutes: 30 })).toBe("Alle 30 Minuten");
  });

  it("says how long until the next run", () => {
    const now = Date.parse("2026-12-16T21:00:00Z");
    expect(untilText("2026-12-16T21:00:30Z", now)).toBe("now");
    expect(untilText("2026-12-16T21:20:00Z", now)).toBe("in 20 min");
    expect(untilText("2026-12-17T02:00:00Z", now)).toBe("in 5 h");
    expect(untilText("2026-12-20T02:00:00Z", now)).toBe("in 3 days");
  });
});
