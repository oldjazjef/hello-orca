import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BoardResponse } from "@orca/protocol";
import { Stack } from "../src/stack.js";

// An agent works on the project board through the real tool chain: Claude Code → runner MCP server → the host's tool
// relay → the host's file bridge → the server's host API → the board, and back.

describe("agent on the board", () => {
  const stack = new Stack();

  beforeAll(async () => {
    await stack.start();
  });

  afterAll(async () => {
    await stack.stop();
  });

  it("reads the board, looks at it and adds a note that people see", async () => {
    const { llm } = stack.rig;
    const project = await stack.project("Studio", { "README.md": "# Studio\n" });
    await stack.api.ok("POST", `${project.path}/board/ops`, {
      ops: [{ op: "create", element: { kind: "note", x: 0, y: 0, w: 240, h: 120, text: "Idea: a dark mode", color: "#fff3a0" } }],
    });
    llm.script({
      match: "Sketch the idea on the board",
      steps: [
        { kind: "tool", name: "mcp__orca__board_read", input: {} },
        { kind: "tool", name: "mcp__orca__board_view", input: {} },
        { kind: "tool", name: "mcp__orca__board_edit", input: { ops: [{ op: "create", element: { kind: "note", x: 300, y: 0, w: 240, h: 120, text: "Agent: dark mode needs a toggle", color: "#a0e0ff" } }] } },
      ],
      finalText: "I put my note next to yours.",
    });

    await stack.post(project, "@dev Sketch the idea on the board");
    const job = await stack.jobUntil(project, "Sketch the idea on the board", ["succeeded", "failed"]);
    expect(job.status, `${job.error ?? ""}\n${stack.rig.logger.lines.join("\n")}`).toBe("succeeded");

    const calls = llm.callsOf("Sketch the idea on the board");
    // On a compatible endpoint the hello-orca tools are offered upfront (not deferred behind Claude Code's tool search,
    // which only Anthropic's API supports).
    expect(calls[0]?.tools).toEqual(expect.arrayContaining(["mcp__orca__board_read", "mcp__orca__board_view", "mcp__orca__board_edit"]));
    // Each tool answered (a result arrives with the model's next request): the board as JSON, the rendered PNG, the edit.
    expect(calls[1]?.toolResults.join("\n")).toContain("Idea: a dark mode");
    expect(calls[2]?.toolResults.join("\n")).toMatch(/\[Image: [^\]]+\.png\]/);
    expect(calls[3]?.toolResults.join("\n")).toMatch(/^Board changed \(version 2\)/);

    const board = BoardResponse.parse(await stack.api.ok("GET", `${project.path}/board`));
    const texts = board.elements.flatMap((element) => (element.data.kind === "note" ? [element.data.text] : []));
    expect(texts).toEqual(expect.arrayContaining(["Idea: a dark mode", "Agent: dark mode needs a toggle"]));
    // No code changed: no pull request.
    expect(stack.rig.github.pulls.filter((pull) => pull.repo === project.repo)).toHaveLength(0);
  });
});
