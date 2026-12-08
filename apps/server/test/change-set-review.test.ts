import { describe, expect, it } from "vitest";
import { autoMergeNote, type AutoMergeNoteFacts, reviewInstruction, reviewRootText } from "../src/change-sets/change-set-review.js";

const ready = { alias: "mind-world", prNumber: 119, prState: "open" as const, mergeable: true, checks: "none" as const };

function facts(overrides: Partial<AutoMergeNoteFacts> = {}): AutoMergeNoteFacts {
  return { autoMerge: true, status: "open", members: [ready], plan: undefined, notice: null, review: undefined, ...overrides };
}

describe("Freigabe über den Koordinator", () => {
  it("sagt im Change Set, dass hello-orca auf den Plan wartet", () => {
    expect(autoMergeNote(facts({ plan: { coordinatorNumber: 35, status: "executing" } }))).toBe("hello-orca mergt automatisch, sobald der Plan von #35 fertig ist.");
  });

  it("nennt die Blockade und den Koordinator, der prüft", () => {
    expect(autoMergeNote(facts({ plan: { coordinatorNumber: 35, status: "failed" } }))).toBe("Nicht automatisch gemergt: der Plan ist nicht vollständig abgeschlossen.");
    expect(autoMergeNote(facts({ review: { number: 52, status: "running" } }))).toBe("Der Koordinator prüft die Freigabe (#52).");
    expect(autoMergeNote(facts({ autoMerge: false, review: { number: 52, status: "succeeded" } }))).toContain("Empfehlung steht im Hauptchat");
  });

  it("schweigt ohne Auto-Merge und ohne Prüfung sowie bei gemergten Change Sets", () => {
    expect(autoMergeNote(facts({ autoMerge: false }))).toBeNull();
    expect(autoMergeNote(facts({ status: "merged", review: { number: 52, status: "running" } }))).toBeNull();
  });

  it("wartet auf laufende Checks", () => {
    expect(autoMergeNote(facts({ members: [{ ...ready, checks: "pending" }] }))).toBe("hello-orca mergt automatisch, sobald es weitergeht: Checks in «mind-world» laufen noch.");
  });

  it("formuliert Anlass, Erlaubnis und Plan für den Koordinator", () => {
    const text = reviewInstruction({
      number: 38,
      agentHandle: "codex",
      instruction: "Bild-Aufträge",
      creatorHandle: "eme",
      trigger: { kind: "blocked", reason: "der Plan ist nicht vollständig abgeschlossen" },
      autoMerge: true,
      mergeMethod: "merge",
      repositories: [{ alias: "mind-world", branch: "orca/plan-35", commitCount: 1, pullRequestUrl: "https://github.com/o/r/pull/119", prState: "open", mergeable: true, checks: "none" }],
      plan: { coordinatorNumber: 35, status: "failed", tasks: [{ key: "sprites", number: 38, status: "succeeded" }, { key: "integrate", number: 39, status: "failed" }] },
    });
    expect(text).toContain("Du darfst #38 selbst mit mcp__orca__merge_change_set mergen");
    expect(text).toContain("- integrate: Job #39, failed");
    expect(reviewRootText({ number: 38, agentHandle: "codex", creatorHandle: "eme", trigger: { kind: "ready" } })).toBe(
      "@eme Change Set #38 von codex ist bereit zur Freigabe. Ich schaue es mir an und melde mich hier mit einer Empfehlung.",
    );
  });
});
