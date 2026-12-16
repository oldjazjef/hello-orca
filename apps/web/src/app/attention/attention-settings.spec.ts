import type { ChatActivity } from "@orca/protocol";
import { countedTitle, uncountedTitle } from "./attention-title";
import { newAttention } from "./attention-notifier";
import { countedReasons, DEFAULT_ATTENTION_SETTINGS, effectiveState } from "./attention-settings";

const PROJECT = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";

function entry(reasons: ChatActivity["reasons"], working: boolean, chatId: string | null = null): ChatActivity {
  return { projectId: PROJECT, chatId, state: reasons.length > 0 ? "attention" : "working", reasons, working };
}

describe("attention settings", () => {
  const noApprovals = { ...DEFAULT_ATTENTION_SETTINGS, reasons: { plan: false, approval: false, conflict: false } };

  it("always counts questions and sign-ins, the rest per setting", () => {
    expect(countedReasons(["question", "login", "plan", "approval", "conflict"], noApprovals)).toEqual(["question", "login"]);
    expect(countedReasons(["plan", "approval"], DEFAULT_ATTENTION_SETTINGS)).toEqual(["plan", "approval"]);
  });

  it("falls back to working or nothing when no reason counts", () => {
    expect(effectiveState(entry(["approval"], false), DEFAULT_ATTENTION_SETTINGS)).toBe("attention");
    expect(effectiveState(entry(["approval"], false), noApprovals)).toBeUndefined();
    expect(effectiveState(entry(["approval"], true), noApprovals)).toBe("working");
    expect(effectiveState(entry(["question"], true), noApprovals)).toBe("attention");
  });

  it("puts the number in front of the tab title and takes it away again", () => {
    expect(countedTitle("Game", 2)).toBe("(2) Game");
    expect(countedTitle("Game", 0)).toBe("Game");
    expect(uncountedTitle("(12) Game")).toBe("Game");
  });

  it("notifies only about new chat and reason pairs", () => {
    const before = new Set([`${PROJECT}/#approval`]);
    const fresh = newAttention(before, [entry(["approval", "question"], true)], (item) => item.reasons);
    expect(fresh.map((item) => item.reason)).toEqual(["question"]);
  });
});
