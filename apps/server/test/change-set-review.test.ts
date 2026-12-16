import { describe, expect, it } from "vitest";
import { autoMergeNote, type AutoMergeNoteFacts, reviewInstruction, reviewRootText } from "../src/change-sets/change-set-review.js";

const ready = { alias: "mind-world", prNumber: 119, prState: "open" as const, mergeable: true, checks: "none" as const };

function facts(overrides: Partial<AutoMergeNoteFacts> = {}): AutoMergeNoteFacts {
  return { autoMerge: true, status: "open", members: [ready], plan: undefined, notice: null, review: undefined, ...overrides };
}

describe("Approval via the coordinator", () => {
  it("says in the change set that hello-orca is waiting for the plan", () => {
    expect(autoMergeNote(facts({ plan: { coordinatorNumber: 35, status: "executing" } }))).toBe("hello-orca merges automatically as soon as the plan of #35 is done.");
  });

  it("names the block and the coordinator who checks", () => {
    expect(autoMergeNote(facts({ plan: { coordinatorNumber: 35, status: "failed" } }))).toBe("Not merged automatically: the plan is not completely finished.");
    expect(autoMergeNote(facts({ review: { number: 52, status: "running" } }))).toBe("The coordinator is checking the approval (#52).");
    expect(autoMergeNote(facts({ autoMerge: false, review: { number: 52, status: "succeeded" } }))).toContain("recommendation is in the main chat");
  });

  it("stays silent without auto-merge and without a check, and for merged change sets", () => {
    expect(autoMergeNote(facts({ autoMerge: false }))).toBeNull();
    expect(autoMergeNote(facts({ status: "merged", review: { number: 52, status: "running" } }))).toBeNull();
  });

  it("waits for running checks", () => {
    expect(autoMergeNote(facts({ members: [{ ...ready, checks: "pending" }] }))).toBe("hello-orca merges automatically as soon as it can continue: checks in \"mind-world\" are still running.");
  });

  it("formulates reason, permission and plan for the coordinator", () => {
    const text = reviewInstruction({
      number: 38,
      agentHandle: "codex",
      instruction: "Image tasks",
      creatorHandle: "eme",
      trigger: { kind: "blocked", reason: "the plan is not completely finished" },
      autoMerge: true,
      mergeMethod: "merge",
      repositories: [{ alias: "mind-world", branch: "orca/plan-35", commitCount: 1, pullRequestUrl: "https://github.com/o/r/pull/119", prState: "open", mergeable: true, checks: "none" }],
      plan: { coordinatorNumber: 35, status: "failed", tasks: [{ key: "sprites", number: 38, status: "succeeded" }, { key: "integrate", number: 39, status: "failed" }] },
    });
    expect(text).toContain("You may merge #38 yourself with mcp__orca__merge_change_set");
    expect(text).toContain("- integrate: Job #39, failed");
    expect(reviewRootText({ number: 38, agentHandle: "codex", creatorHandle: "eme", trigger: { kind: "ready" } })).toBe(
      "@eme Change set #38 from codex is ready for approval. I will look at it and get back here with a recommendation.",
    );
  });
});
