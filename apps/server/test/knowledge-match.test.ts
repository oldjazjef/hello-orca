import { describe, expect, it } from "vitest";
import { firstSentence, matchKnowledge, type MatchCandidate, rankForStarter, stem, topicWords } from "../src/knowledge/knowledge-match.js";

const rule = (id: string, title: string, body = "", tags: string[] = []): MatchCandidate => ({ id, kind: "rule", title, body, tags });

describe("topicWords", () => {
  it("drops stop words and short words and stems plurals", () => {
    expect(topicWords("Please add pagination to the invoice lists")).toEqual(["pagination", "invoic", "list"]);
    expect(topicWords("Bitte die Listen mit Seitenzahlen versehen")).toContain("list");
    expect(topicWords("the invoices and the invoice")).toEqual(["invoic"]);
  });

  it("stems without shortening short words", () => {
    expect(stem("lists")).toBe("list");
    expect(stem("uses")).toBe("uses");
    expect(stem("gas")).toBe("gas");
  });
});

describe("matchKnowledge", () => {
  const candidates = [
    rule("r1", "Lists use cursor pagination", "Never offset pagination for large invoice tables."),
    rule("r2", "Use pnpm", "Never npm.", ["tooling"]),
    rule("r3", "Dates are stored in UTC", "Convert at the edge."),
    rule("r4", "Invoice numbers are gapless", "Legal requirement.", ["pagination"]),
  ];

  it("returns the best matches above the threshold, best first", () => {
    const matches = matchKnowledge("Add pagination to the invoice list", candidates, 3);
    expect(matches.map((match) => match.id)).toEqual(["r1", "r4"]);
    expect(matches[0]?.words).toEqual(expect.arrayContaining(["pagination", "invoic", "list"]));
  });

  it("needs two different words and a minimum score", () => {
    expect(matchKnowledge("pagination", candidates, 3)).toEqual([]);
    expect(matchKnowledge("Make the logo bigger", candidates, 3)).toEqual([]);
  });

  it("respects the limit and the excluded entries", () => {
    expect(matchKnowledge("Add pagination to the invoice list", candidates, 1).map((match) => match.id)).toEqual(["r1"]);
    expect(matchKnowledge("Add pagination to the invoice list", candidates, 3, new Set(["r1"])).map((match) => match.id)).toEqual(["r4"]);
  });

  it("is deterministic for equal scores", () => {
    const same = [rule("b", "Cache invalidation rules", "x"), rule("a", "Cache invalidation rules", "x")];
    expect(matchKnowledge("cache invalidation", same, 2).map((match) => match.id)).toEqual(["a", "b"]);
  });
});

describe("firstSentence and rankForStarter", () => {
  it("takes the first sentence as plain text", () => {
    expect(firstSentence("**Use** pnpm. Never npm because of the lockfile.")).toBe("Use pnpm.");
    expect(firstSentence("x".repeat(300), 20)).toHaveLength(20);
  });

  it("ranks by overlap with title and tags", () => {
    const ranked = rankForStarter("Webshop for invoices", [rule("a", "Cache policy"), rule("b", "Invoices are immutable once sent", "", ["shop"])]);
    expect(ranked[0]?.id).toBe("b");
  });
});
