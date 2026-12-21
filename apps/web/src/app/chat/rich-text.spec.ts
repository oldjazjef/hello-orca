import { codeTokens, inlineParts, richBlocks, splitInstruction } from "./markdown";
import { assignmentOf } from "./chat-message";
import type { ChatMessage } from "@orca/protocol";

describe("richBlocks (simple Markdown in replies)", () => {
  it("splits paragraphs at blank lines and keeps line breaks", () => {
    expect(richBlocks("First line\nsecond line\n\nNew paragraph")).toEqual([
      { kind: "paragraph", lines: [[{ text: "First line", style: "plain" }], [{ text: "second line", style: "plain" }]] },
      { kind: "paragraph", lines: [[{ text: "New paragraph", style: "plain" }]] },
    ]);
  });

  it("recognises bullet lists, numbered lists and headings", () => {
    const blocks = richBlocks("## Status\n- Job #29 succeeded\n- Job #30 running\n1. first\n2. then");
    expect(blocks.map((block) => block.kind)).toEqual(["heading", "list", "list"]);
    expect(blocks[1]).toEqual({ kind: "list", ordered: false, start: 1, items: [
        [
          { text: "Job ", style: "plain" },
          { text: "#29", style: "job", jobNumber: 29 },
          { text: " succeeded", style: "plain" },
        ],
        [
          { text: "Job ", style: "plain" },
          { text: "#30", style: "job", jobNumber: 30 },
          { text: " running", style: "plain" },
        ],
      ],
    });
    expect(blocks[2]).toMatchObject({ kind: "list", ordered: true });
  });

  it("leaves code blocks unchanged", () => {
    expect(richBlocks("```\n**not bold**\n- no list\n```")).toEqual([{ kind: "code", language: "", text: "**not bold**\n- no list" }]);
  });

  it("ends a list when normal text follows", () => {
    expect(richBlocks("- a\nText").map((block) => block.kind)).toEqual(["list", "paragraph"]);
  });
});

describe("inlineParts", () => {
  it("recognises bold, italic and code", () => {
    expect(inlineParts("**Present in code:** file `main.ts` is *new*")).toEqual([
      { text: "Present in code:", style: "strong" },
      { text: " file ", style: "plain" },
      { text: "main.ts", style: "code" },
      { text: " is ", style: "plain" },
      { text: "new", style: "em" },
    ]);
  });

  it("leaves unclosed markers and operators as text", () => {
    expect(inlineParts("2 * 3 = 6 and **open")).toEqual([{ text: "2 * 3 = 6 and **open", style: "plain" }]);
  });
});

describe("Markdown extensions", () => {
  it("remembers the language of a code block and highlights it", () => {
    const [block] = richBlocks("```ts\nconst a = \"x\"; // comment\n```");
    expect(block).toEqual({ kind: "code", language: "ts", text: 'const a = "x"; // comment' });
    const kinds = codeTokens('const a = "x"; // comment', "ts").map((token) => token.kind);
    expect(kinds).toEqual(["keyword", "plain", "string", "plain", "comment"]);
  });

  it("highlights diffs line by line", () => {
    expect(codeTokens("@@ x\n+new\n-old", "diff").map((token) => token.kind)).toEqual(["meta", "added", "removed"]);
  });

  it("recognises links, bare URLs and @mentions", () => {
    expect(inlineParts("See [PR 116](https://github.com/a/b/pull/116), https://example.com/x. Thanks @coder")).toEqual([
      { text: "See ", style: "plain" },
      { text: "PR 116", style: "link", href: "https://github.com/a/b/pull/116" },
      { text: ", ", style: "plain" },
      { text: "https://example.com/x", style: "link", href: "https://example.com/x" },
      { text: ". Thanks ", style: "plain" },
      { text: "@coder", style: "mention" },
    ]);
    expect(inlineParts("ada@example.com")).toEqual([{ text: "ada@example.com", style: "plain" }]);
    expect(inlineParts("Use @ref:mira and @job:12")).toEqual([
      { text: "Use ", style: "plain" },
      { text: "@ref:mira", style: "mention" },
      { text: " and ", style: "plain" },
      { text: "@job:12", style: "job", jobNumber: 12 },
    ]);
  });

  it("recognises job numbers but not anchors, colours or issue refs inside words", () => {
    expect(inlineParts("Done in #12, see (#3).")).toEqual([
      { text: "Done in ", style: "plain" },
      { text: "#12", style: "job", jobNumber: 12 },
      { text: ", see (", style: "plain" },
      { text: "#3", style: "job", jobNumber: 3 },
      { text: ").", style: "plain" },
    ]);
    expect(inlineParts("colour #fff and a#12 and #12abc")).toEqual([{ text: "colour #fff and a#12 and #12abc", style: "plain" }]);
  });

  it("recognises tables, quotes and rules", () => {
    const blocks = richBlocks("| Job | Status |\n|---|---|\n| #34 | green |\n\n> Note\n\n---");
    expect(blocks.map((block) => block.kind)).toEqual(["table", "quote", "rule"]);
    expect(blocks[0]).toMatchObject({ kind: "table", rows: [[[{ text: "#34" }], [{ text: "green" }]]] });
  });

  it("keeps the start number of numbered lists", () => {
    expect(richBlocks("3. three\n4. four")[0]).toMatchObject({ kind: "list", ordered: true, start: 3 });
  });
});

describe("splitInstruction (title of a task)", () => {
  it("takes a short first line as the title", () => {
    expect(splitInstruction("**Resolve conflict in PR 116**\n\n- merge `origin/main`")).toEqual({ title: "Resolve conflict in PR 116", rest: "- merge `origin/main`" });
  });

  it("shortens a long paragraph to the first sentence and keeps the full text", () => {
    const text = `PR 116 has conflicts. ${"Keep going. ".repeat(20)}`;
    expect(splitInstruction(text)).toEqual({ title: "PR 116 has conflicts.", rest: text.trim() });
  });
});

describe("assignmentOf (task from agent to agent)", () => {
  const job = { id: "j1", instruction: "Resolve conflict\n\nDetails", agentHandle: "coder", coordinator: false };
  const message = (kind: ChatMessage["kind"], body: string): Pick<ChatMessage, "kind" | "body" | "jobId"> => ({ kind, body, jobId: "j1" });

  it("separates header line and task", () => {
    expect(assignmentOf(message("agent", "Plan step fix (plan from #33): Resolve conflict\n\nDetails"), job)).toEqual({
      lead: "Plan step fix (plan from #33)",
      instruction: "Resolve conflict\n\nDetails",
      agentHandle: "coder",
    });
  });

  it("leaves messages from humans as they are", () => {
    expect(assignmentOf(message("human", "@coder Resolve conflict\n\nDetails"), job)).toBeNull();
  });
});
