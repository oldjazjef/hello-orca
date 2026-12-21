import type { ChatActivity } from "@orca/protocol";
import { DEFAULT_ATTENTION_SETTINGS } from "../attention/attention-settings";
import { projectStatus } from "./chat-activity";

const P = "33333333-3333-4333-8333-333333333333";
const OTHER = "55555555-5555-4555-8555-555555555555";

function entry(overrides: Partial<ChatActivity>): ChatActivity {
  return { projectId: P, chatId: null, state: "working", reasons: [], working: false, ...overrides };
}

describe("projectStatus", () => {
  it("merges the chats of a project: reasons in a fixed order, running if any job is open", () => {
    const status = projectStatus(
      [entry({ reasons: ["conflict", "question"], state: "attention" }), entry({ chatId: OTHER, working: true }), entry({ projectId: OTHER, reasons: ["login"] })],
      DEFAULT_ATTENTION_SETTINGS,
      P,
    );
    expect(status).toEqual({ reasons: ["question", "conflict"], attentionChats: 1, working: true });
  });

  it("follows the settings and drops projects where nothing is going on", () => {
    const settings = { ...DEFAULT_ATTENTION_SETTINGS, reasons: { plan: false, approval: false, conflict: false } };
    expect(projectStatus([entry({ reasons: ["approval"], state: "attention" })], settings, P)).toBeUndefined();
    expect(projectStatus([], DEFAULT_ATTENTION_SETTINGS, P)).toBeUndefined();
  });
});
