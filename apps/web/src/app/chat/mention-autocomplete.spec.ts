import type { ContextMentionCandidate, MentionCandidate } from "@orca/protocol";
import { extractMentionHandles } from "@orca/protocol";
import { activeMention, filterCandidates, insertMention, insertSuggestion, jobTargetsIn, suggestionsFor, suggestionToken, uniqueByHandle } from "./mention-autocomplete";

const CANDIDATES: MentionCandidate[] = [
  { kind: "agent", handle: "coder", label: "Coder", detail: "Team Development · claude" },
  { kind: "agent", handle: "code-reviewer", label: "Reviewer", detail: "Team Development · claude" },
  { kind: "team", handle: "graphics", label: "Team Graphics", detail: null },
  { kind: "user", handle: "ada", label: "Ada Lovelace", detail: null },
];

describe("activeMention", () => {
  it("recognises an @mention at the start of a word before the cursor", () => {
    expect(activeMention("@co", 3)).toEqual({ start: 0, query: "co" });
    expect(activeMention("hello @Co", 9)).toEqual({ start: 6, query: "co" });
    expect(activeMention("@", 1)).toEqual({ start: 0, query: "" });
  });

  it("ignores @ in the middle of addresses, paths and words", () => {
    expect(activeMention("ada@example.com", 15)).toBeUndefined();
    expect(activeMention("path/@coder", 11)).toBeUndefined();
  });

  it("is only open while the cursor is directly after the handle", () => {
    expect(activeMention("@coder hello", 12)).toBeUndefined();
    expect(activeMention("@coder hello", 6)).toEqual({ start: 0, query: "coder" });
  });
});

describe("filterCandidates", () => {
  it("puts handle matches before name matches and returns all for an empty query", () => {
    expect(filterCandidates(CANDIDATES, "co").map((c) => c.handle)).toEqual(["code-reviewer", "coder"]);
    expect(filterCandidates(CANDIDATES, "lovelace").map((c) => c.handle)).toEqual(["ada"]);
    expect(filterCandidates(CANDIDATES, "").length).toBe(CANDIDATES.length);
    expect(filterCandidates(CANDIDATES, "zzz")).toEqual([]);
  });

  it("limits the number of suggestions", () => {
    expect(filterCandidates(CANDIDATES, "", 2)).toHaveLength(2);
  });
});

describe("insertMention", () => {
  it("replaces the open @mention with the handle and puts the cursor after it", () => {
    const mention = activeMention("hello @gr and more", 9);
    expect(mention).toBeDefined();
    if (mention === undefined) {
      return;
    }
    expect(insertMention("hello @gr and more", 9, mention, "graphics")).toEqual({ text: "hello @graphics  and more", caret: 16 });
  });
});

describe("Parsing of @mentions as on the server", () => {
  it("finds handles in lower case and without duplicates", () => {
    expect(extractMentionHandles("@Coder please @coder and @graphics-")).toEqual(["coder", "graphics"]);
  });

  it("skips email addresses and paths", () => {
    expect(extractMentionHandles("ada@coder.ch and /path/@graphics")).toEqual([]);
  });

  it("returns only agents and teams as task targets", () => {
    const targets = jobTargetsIn(extractMentionHandles("@ada @coder @graphics"), CANDIDATES);
    expect(targets.map((c) => c.handle)).toEqual(["coder", "graphics"]);
  });
});

describe("Suggestions per handle", () => {
  it("shows each handle only once; agent wins over team over member", () => {
    const doubled: MentionCandidate[] = [
      { kind: "team", handle: "coordination", label: "Coordination", detail: "Team" },
      { kind: "agent", handle: "coordinator", label: "Coordinator", detail: "Agent in team Coordination (claude)" },
      { kind: "team", handle: "coordinator", label: "Coordinator (Team)", detail: "Team" },
      { kind: "user", handle: "coordinator", label: "Coordinator Person", detail: "Member" },
    ];
    expect(filterCandidates(doubled, "coordin").map((c) => [c.kind, c.handle])).toEqual([
      ["team", "coordination"],
      ["agent", "coordinator"],
    ]);
    expect(uniqueByHandle(doubled).map((c) => c.kind)).toEqual(["team", "agent"]);
  });

  it("compares handles case-insensitively", () => {
    const mixed: MentionCandidate[] = [
      { kind: "team", handle: "Graphics", label: "Graphics", detail: "Team" },
      { kind: "agent", handle: "graphics", label: "Designer", detail: "Agent in team Graphics (codex)" },
    ];
    expect(uniqueByHandle(mixed).map((c) => c.label)).toEqual(["Designer"]);
  });
});

const CONTEXT: ContextMentionCandidate[] = [
  { kind: "ref", key: "mira", label: "Mira", detail: "character", referenceKind: "character", elementCount: null, jobStatus: null },
  { kind: "ref", key: "house-style", label: "House style", detail: "style", referenceKind: "style", elementCount: null, jobStatus: null },
  { kind: "board", key: "level-ideas", label: "Level ideas", detail: "3 elements", referenceKind: null, elementCount: 3, jobStatus: null },
  { kind: "file", key: "drafts/logo.png", label: "logo.png", detail: null, referenceKind: null, elementCount: null, jobStatus: null },
  { kind: "file", key: "Ideen/Logo neu.png", label: "Logo neu.png", detail: null, referenceKind: null, elementCount: null, jobStatus: null },
  { kind: "job", key: "12", label: "Draw the title screen", detail: "@coder", referenceKind: null, elementCount: null, jobStatus: "succeeded" },
  { kind: "job", key: "7", label: "Mira walking cycle", detail: "@coder", referenceKind: null, elementCount: null, jobStatus: "running" },
];

function tokens(text: string): string[] {
  const mention = activeMention(text, text.length);
  return mention === undefined ? [] : suggestionsFor(mention, CANDIDATES, CONTEXT).map(suggestionToken);
}

describe("Context mentions (@ref:, @board:, @file:, @job:)", () => {
  it("keeps the colon part in the open mention", () => {
    expect(activeMention("look at @ref:Mi", 15)).toEqual({ start: 8, query: "ref:mi" });
    expect(activeMention("@job:#1", 7)).toEqual({ start: 0, query: "job:#1" });
  });

  it("offers the categories after people for a bare @", () => {
    expect(tokens("@")).toEqual(["ada", "code-reviewer", "coder", "graphics", "ref:", "board:", "file:", "job:"]);
  });

  it("lists only items of the typed kind after the colon, key prefix before name match", () => {
    expect(tokens("@ref:")).toEqual(["ref:mira", "ref:house-style"]);
    expect(tokens("@ref:sty")).toEqual(["ref:house-style"]);
    expect(tokens("@board:")).toEqual(["board:level-ideas"]);
    expect(tokens("@job:#1")).toEqual(["job:12"]);
    expect(tokens("@job:walk")).toEqual(["job:7"]);
    expect(tokens("@team:")).toEqual([]);
  });

  it("completes files by any part of the path and quotes paths with spaces", () => {
    expect(activeMention("see @file:drafts/lo", 19)).toEqual({ start: 4, query: "file:drafts/lo" });
    expect(tokens("@file:drafts/")).toEqual(["file:drafts/logo.png"]);
    expect(tokens("@file:logo")).toEqual(["file:drafts/logo.png", 'file:"Ideen/Logo neu.png"']);
    expect(tokens('@file:"ideen/logo n')).toEqual(['file:"Ideen/Logo neu.png"']);
    expect(tokens("@file:drafts/logo.png ")).toEqual([]);
  });

  it("finds references, boards and jobs by name from two letters without the category", () => {
    expect(tokens("@mi")).toEqual(["ref:mira", "job:7"]);
    expect(tokens("@j")).toEqual(["job:"]);
  });

  it("inserts a category without a space (the list stays open) and an item with a space", () => {
    const text = "see @re";
    const mention = activeMention(text, text.length);
    expect(mention).toBeDefined();
    if (mention === undefined) {
      return;
    }
    expect(insertSuggestion(text, text.length, mention, { type: "category", kind: "ref" })).toEqual({ text: "see @ref:", caret: 9 });
    const open = activeMention("see @ref:mi", 11);
    if (open === undefined) {
      throw new Error("mention expected");
    }
    const mira = CONTEXT[0];
    if (mira === undefined) {
      throw new Error("candidate expected");
    }
    expect(insertSuggestion("see @ref:mi", 11, open, { type: "context", candidate: mira })).toEqual({ text: "see @ref:mira ", caret: 14 });
  });
});
