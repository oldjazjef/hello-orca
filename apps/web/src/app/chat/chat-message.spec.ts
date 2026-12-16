import type { ChatMessage } from "@orca/protocol";
import { bodyParts } from "./chat-message";
import { dayLabel, withSeparators } from "./project-chat";

describe("bodyParts (@mentions als eigene Stücke)", () => {
  it("trennt @mentions vom übrigen Text", () => {
    expect(bodyParts("@coder baue das, danke @grafik-team")).toEqual([
      { text: "@coder", mention: true },
      { text: " baue das, danke ", mention: false },
      { text: "@grafik-team", mention: true },
    ]);
  });

  it("erkennt keine @ mitten im Wort (E-Mail-Adressen)", () => {
    expect(bodyParts("mail an ada@example.com")).toEqual([{ text: "mail an ada@example.com", mention: false }]);
  });

  it("liefert für leeren Text nichts", () => {
    expect(bodyParts("")).toEqual([]);
  });
});

describe("Tagestrenner", () => {
  const now = new Date(2026, 11, 7, 12, 0);
  const at = (day: number, hour: number): string => new Date(2026, 11, day, hour, 0).toISOString();

  it("nennt Heute und Gestern, sonst das Datum", () => {
    expect(dayLabel(at(7, 9), now)).toBe("Heute");
    expect(dayLabel(at(6, 9), now)).toBe("Gestern");
    expect(dayLabel(at(1, 9), now)).toContain("1");
  });

  it("setzt einen Trenner nur beim Tageswechsel", () => {
    const message = (id: string, createdAt: string): ChatMessage => ({ id, createdAt, body: "", kind: "human", projectId: id, threadId: null, chatId: null, authorUserId: null, authorName: null, authorAgentId: null, mentions: [], jobId: null, question: null, planId: null, attachments: [], files: [] });
    const entries = withSeparators([message("a", at(6, 9)), message("b", at(6, 10)), message("c", at(7, 9))], now);
    expect(entries.map((entry) => entry.separator)).toEqual(["Gestern", null, "Heute"]);
  });
});
