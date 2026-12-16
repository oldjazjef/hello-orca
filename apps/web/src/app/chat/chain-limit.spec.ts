import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../i18n/i18n";
import { chainLimitText } from "./chain-limit";
import { verifyText } from "./verify-text";

describe("Loop protection and verify loop texts", () => {
  afterEach(() => {
    setLocale("en");
  });

  it("translates the limit from the queue reason", () => {
    setLocale("de");
    expect(chainLimitText("Loop protection: the chain has reached its limit (25 jobs)")).toBe("25 Jobs");
    expect(chainLimitText("Loop protection: the chain has reached its limit (6 h run time)")).toBe("6 h Laufzeit");
    setLocale("en");
    expect(chainLimitText("Loop protection: the chain has reached its limit ($10.00 costs)")).toBe("$10.00 costs");
    expect(chainLimitText("something else")).toBe("something else");
  });

  it("describes the verify loop's result", () => {
    expect(verifyText(null)).toBeUndefined();
    expect(verifyText({ ok: true, repairRounds: 0, command: "pnpm run test" })).toBe("green: pnpm run test");
    expect(verifyText({ ok: true, repairRounds: 2, command: "pnpm run test" })).toBe("green after 2 repair rounds: pnpm run test");
    setLocale("de");
    expect(verifyText({ ok: false, repairRounds: 2, command: "cargo test --quiet" })).toBe("rot nach 2 Reparaturrunden: cargo test --quiet");
  });
});
