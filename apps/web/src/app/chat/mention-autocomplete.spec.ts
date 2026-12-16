import type { MentionCandidate } from "@orca/protocol";
import { extractMentionHandles } from "@orca/protocol";
import { activeMention, filterCandidates, insertMention, jobTargetsIn, uniqueByHandle } from "./mention-autocomplete";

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
