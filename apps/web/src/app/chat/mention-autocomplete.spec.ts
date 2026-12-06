import type { MentionCandidate } from "@orca/protocol";
import { extractMentionHandles } from "@orca/protocol";
import { activeMention, filterCandidates, insertMention, jobTargetsIn, uniqueByHandle } from "./mention-autocomplete";

const CANDIDATES: MentionCandidate[] = [
  { kind: "agent", handle: "coder", label: "Coder", detail: "Team Entwicklung · claude" },
  { kind: "agent", handle: "code-reviewer", label: "Reviewer", detail: "Team Entwicklung · claude" },
  { kind: "team", handle: "grafik", label: "Team Grafik", detail: null },
  { kind: "user", handle: "ada", label: "Ada Lovelace", detail: null },
];

describe("activeMention", () => {
  it("erkennt eine @mention am Wortanfang vor dem Cursor", () => {
    expect(activeMention("@co", 3)).toEqual({ start: 0, query: "co" });
    expect(activeMention("hallo @Co", 9)).toEqual({ start: 6, query: "co" });
    expect(activeMention("@", 1)).toEqual({ start: 0, query: "" });
  });

  it("ignoriert @ mitten in Adressen, Pfaden und Wörtern", () => {
    expect(activeMention("ada@example.com", 15)).toBeUndefined();
    expect(activeMention("pfad/@coder", 11)).toBeUndefined();
  });

  it("ist nur offen, solange der Cursor direkt hinter dem Handle steht", () => {
    expect(activeMention("@coder hallo", 12)).toBeUndefined();
    expect(activeMention("@coder hallo", 6)).toEqual({ start: 0, query: "coder" });
  });
});

describe("filterCandidates", () => {
  it("stellt Handle-Treffer vor Namenstreffer und liefert alle bei leerem Suchtext", () => {
    expect(filterCandidates(CANDIDATES, "co").map((c) => c.handle)).toEqual(["code-reviewer", "coder"]);
    expect(filterCandidates(CANDIDATES, "lovelace").map((c) => c.handle)).toEqual(["ada"]);
    expect(filterCandidates(CANDIDATES, "").length).toBe(CANDIDATES.length);
    expect(filterCandidates(CANDIDATES, "zzz")).toEqual([]);
  });

  it("begrenzt die Anzahl der Vorschläge", () => {
    expect(filterCandidates(CANDIDATES, "", 2)).toHaveLength(2);
  });
});

describe("insertMention", () => {
  it("ersetzt die offene @mention durch den Handle und setzt den Cursor dahinter", () => {
    const mention = activeMention("hallo @gr und mehr", 9);
    expect(mention).toBeDefined();
    if (mention === undefined) {
      return;
    }
    expect(insertMention("hallo @gr und mehr", 9, mention, "grafik")).toEqual({ text: "hallo @grafik  und mehr", caret: 14 });
  });
});

describe("Parsing der @mentions wie im Server", () => {
  it("findet Handles klein geschrieben und ohne Doppelte", () => {
    expect(extractMentionHandles("@Coder bitte @coder und @grafik-")).toEqual(["coder", "grafik"]);
  });

  it("überspringt E-Mail-Adressen und Pfade", () => {
    expect(extractMentionHandles("ada@coder.ch und /pfad/@grafik")).toEqual([]);
  });

  it("liefert nur Agents und Teams als Auftragsziele", () => {
    const targets = jobTargetsIn(extractMentionHandles("@ada @coder @grafik"), CANDIDATES);
    expect(targets.map((c) => c.handle)).toEqual(["coder", "grafik"]);
  });
});

describe("Vorschläge je Handle", () => {
  it("zeigt jedes Handle nur einmal; Agent gewinnt vor Team vor Mitglied", () => {
    const doubled: MentionCandidate[] = [
      { kind: "team", handle: "koordination", label: "Koordination", detail: "Team" },
      { kind: "agent", handle: "koordinator", label: "Koordinator", detail: "Agent im Team Koordination (claude)" },
      { kind: "team", handle: "koordinator", label: "Koordinator (Team)", detail: "Team" },
      { kind: "user", handle: "koordinator", label: "Koordinator Person", detail: "Mitglied" },
    ];
    expect(filterCandidates(doubled, "koordin").map((c) => [c.kind, c.handle])).toEqual([
      ["team", "koordination"],
      ["agent", "koordinator"],
    ]);
    expect(uniqueByHandle(doubled).map((c) => c.kind)).toEqual(["team", "agent"]);
  });

  it("vergleicht Handles ohne Beachtung der Gross- und Kleinschreibung", () => {
    const mixed: MentionCandidate[] = [
      { kind: "team", handle: "Grafik", label: "Grafik", detail: "Team" },
      { kind: "agent", handle: "grafik", label: "Grafiker", detail: "Agent im Team Grafik (codex)" },
    ];
    expect(uniqueByHandle(mixed).map((c) => c.label)).toEqual(["Grafiker"]);
  });
});
