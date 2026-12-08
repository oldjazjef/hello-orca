import { codeTokens, inlineParts, richBlocks, splitInstruction } from "./markdown";
import { assignmentOf } from "./chat-message";
import type { ChatMessage } from "@orca/protocol";

describe("richBlocks (einfaches Markdown in Antworten)", () => {
  it("trennt Absätze an Leerzeilen und behält Zeilenumbrüche", () => {
    expect(richBlocks("Erste Zeile\nzweite Zeile\n\nNeuer Absatz")).toEqual([
      { kind: "paragraph", lines: [[{ text: "Erste Zeile", style: "plain" }], [{ text: "zweite Zeile", style: "plain" }]] },
      { kind: "paragraph", lines: [[{ text: "Neuer Absatz", style: "plain" }]] },
    ]);
  });

  it("erkennt Aufzählungen, nummerierte Listen und Überschriften", () => {
    const blocks = richBlocks("## Stand\n- Job #29 erfolgreich\n- Job #30 läuft\n1. zuerst\n2. dann");
    expect(blocks.map((block) => block.kind)).toEqual(["heading", "list", "list"]);
    expect(blocks[1]).toEqual({ kind: "list", ordered: false, start: 1, items: [[{ text: "Job #29 erfolgreich", style: "plain" }], [{ text: "Job #30 läuft", style: "plain" }]] });
    expect(blocks[2]).toMatchObject({ kind: "list", ordered: true });
  });

  it("lässt Codeblöcke unverändert", () => {
    expect(richBlocks("```\n**kein fett**\n- keine Liste\n```")).toEqual([{ kind: "code", language: "", text: "**kein fett**\n- keine Liste" }]);
  });

  it("beendet eine Liste, wenn normaler Text folgt", () => {
    expect(richBlocks("- a\nText").map((block) => block.kind)).toEqual(["list", "paragraph"]);
  });
});

describe("inlineParts", () => {
  it("erkennt fett, kursiv und Code", () => {
    expect(inlineParts("**Im Code vorhanden:** Datei `main.ts` ist *neu*")).toEqual([
      { text: "Im Code vorhanden:", style: "strong" },
      { text: " Datei ", style: "plain" },
      { text: "main.ts", style: "code" },
      { text: " ist ", style: "plain" },
      { text: "neu", style: "em" },
    ]);
  });

  it("lässt nicht geschlossene Marker und Rechenzeichen als Text stehen", () => {
    expect(inlineParts("2 * 3 = 6 und **offen")).toEqual([{ text: "2 * 3 = 6 und **offen", style: "plain" }]);
  });
});

describe("Markdown-Erweiterungen", () => {
  it("merkt sich die Sprache eines Codeblocks und färbt ein", () => {
    const [block] = richBlocks("```ts\nconst a = \"x\"; // Kommentar\n```");
    expect(block).toEqual({ kind: "code", language: "ts", text: 'const a = "x"; // Kommentar' });
    const kinds = codeTokens('const a = "x"; // Kommentar', "ts").map((token) => token.kind);
    expect(kinds).toEqual(["keyword", "plain", "string", "plain", "comment"]);
  });

  it("färbt Diffs zeilenweise", () => {
    expect(codeTokens("@@ x\n+neu\n-alt", "diff").map((token) => token.kind)).toEqual(["meta", "added", "removed"]);
  });

  it("erkennt Links, nackte URLs und @mentions", () => {
    expect(inlineParts("Siehe [PR 116](https://github.com/a/b/pull/116), https://example.com/x. Danke @coder")).toEqual([
      { text: "Siehe ", style: "plain" },
      { text: "PR 116", style: "link", href: "https://github.com/a/b/pull/116" },
      { text: ", ", style: "plain" },
      { text: "https://example.com/x", style: "link", href: "https://example.com/x" },
      { text: ". Danke ", style: "plain" },
      { text: "@coder", style: "mention" },
    ]);
    expect(inlineParts("ada@example.com")).toEqual([{ text: "ada@example.com", style: "plain" }]);
  });

  it("erkennt Tabellen, Zitate und Trennlinien", () => {
    const blocks = richBlocks("| Job | Status |\n|---|---|\n| #34 | grün |\n\n> Hinweis\n\n---");
    expect(blocks.map((block) => block.kind)).toEqual(["table", "quote", "rule"]);
    expect(blocks[0]).toMatchObject({ kind: "table", rows: [[[{ text: "#34" }], [{ text: "grün" }]]] });
  });

  it("behält die Startnummer nummerierter Listen", () => {
    expect(richBlocks("3. drei\n4. vier")[0]).toMatchObject({ kind: "list", ordered: true, start: 3 });
  });
});

describe("splitInstruction (Titel eines Auftrags)", () => {
  it("nimmt eine kurze erste Zeile als Titel", () => {
    expect(splitInstruction("**Konflikt in PR 116 lösen**\n\n- `origin/main` mergen")).toEqual({ title: "Konflikt in PR 116 lösen", rest: "- `origin/main` mergen" });
  });

  it("kürzt einen langen Absatz auf den ersten Satz und behält den vollen Text", () => {
    const text = `PR 116 hat Konflikte. ${"Weiter so. ".repeat(20)}`;
    expect(splitInstruction(text)).toEqual({ title: "PR 116 hat Konflikte.", rest: text.trim() });
  });
});

describe("assignmentOf (Auftrag von Agent zu Agent)", () => {
  const job = { id: "j1", instruction: "Konflikt lösen\n\nDetails", agentHandle: "coder", coordinator: false };
  const message = (kind: ChatMessage["kind"], body: string): Pick<ChatMessage, "kind" | "body" | "jobId"> => ({ kind, body, jobId: "j1" });

  it("trennt Kopfzeile und Auftrag", () => {
    expect(assignmentOf(message("agent", "Plan-Schritt fix (Plan von #33): Konflikt lösen\n\nDetails"), job)).toEqual({
      lead: "Plan-Schritt fix (Plan von #33)",
      instruction: "Konflikt lösen\n\nDetails",
      agentHandle: "coder",
    });
  });

  it("lässt Nachrichten von Menschen, wie sie sind", () => {
    expect(assignmentOf(message("human", "@coder Konflikt lösen\n\nDetails"), job)).toBeNull();
  });
});
