import type { ChatMessage } from "@orca/protocol";
import { bodyParts } from "./chat-message";
import { dayLabel, withSeparators } from "./project-chat";

describe("bodyParts (@mentions as separate pieces)", () => {
  it("separates @mentions from the rest of the text", () => {
    expect(bodyParts("@coder build that, thanks @graphics-team")).toEqual([
      { text: "@coder", mention: true },
      { text: " build that, thanks ", mention: false },
      { text: "@graphics-team", mention: true },
    ]);
  });

  it("does not recognise an @ in the middle of a word (email addresses)", () => {
    expect(bodyParts("mail ada@example.com")).toEqual([{ text: "mail ada@example.com", mention: false }]);
  });

  it("returns nothing for empty text", () => {
    expect(bodyParts("")).toEqual([]);
  });
});

describe("Day separators", () => {
  const now = new Date(2026, 11, 7, 12, 0);
  const at = (day: number, hour: number): string => new Date(2026, 11, day, hour, 0).toISOString();

  it("names Today and Yesterday, otherwise the date", () => {
    expect(dayLabel(at(7, 9), now)).toBe("Today");
    expect(dayLabel(at(6, 9), now)).toBe("Yesterday");
    expect(dayLabel(at(1, 9), now)).toContain("1");
  });

  it("inserts a separator only on a change of day", () => {
    const message = (id: string, createdAt: string): ChatMessage => ({ id, createdAt, body: "", kind: "human", projectId: id, threadId: null, chatId: null, authorUserId: null, authorName: null, authorAgentId: null, mentions: [], jobId: null, question: null, planId: null, attachments: [], files: [], knowledgeHint: null });
    const entries = withSeparators([message("a", at(6, 9)), message("b", at(6, 10)), message("c", at(7, 9))], now);
    expect(entries.map((entry) => entry.separator)).toEqual(["Yesterday", null, "Today"]);
  });
});
