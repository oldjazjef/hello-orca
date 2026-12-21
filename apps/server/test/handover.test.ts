import { describe, expect, it } from "vitest";
import { handoverText } from "../src/jobs/handover.js";

describe("handover text", () => {
  it("names the run, the end of its report and error, and the shared branch", () => {
    const text = handoverText({ number: 7, status: "failed", result: `${"a".repeat(3000)}END`, error: `${"b".repeat(2000)}BOOM`, sameBranch: true });
    expect(text.startsWith("Earlier run #7: failed")).toBe(true);
    expect(text).toContain(`…${"a".repeat(1997)}END`);
    expect(text).toContain(`…${"b".repeat(996)}BOOM`);
    expect(text).toContain("commits are on your branch");
  });

  it("leaves out what is missing", () => {
    expect(handoverText({ number: 1, status: "succeeded", result: null, error: null, sameBranch: false })).toBe("Earlier run #1: succeeded");
  });
});
