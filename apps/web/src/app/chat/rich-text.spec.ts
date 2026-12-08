import { inlineParts, richBlocks } from "./rich-text";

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
    expect(blocks[1]).toEqual({ kind: "list", ordered: false, items: [[{ text: "Job #29 erfolgreich", style: "plain" }], [{ text: "Job #30 läuft", style: "plain" }]] });
    expect(blocks[2]).toMatchObject({ kind: "list", ordered: true });
  });

  it("lässt Codeblöcke unverändert", () => {
    expect(richBlocks("```\n**kein fett**\n- keine Liste\n```")).toEqual([{ kind: "code", text: "**kein fett**\n- keine Liste" }]);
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
