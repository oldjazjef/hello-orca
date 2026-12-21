import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Stack, until } from "../src/stack.js";

// A reply in the thread of a finished job continues the work: same agent, same branch and pull request, and Claude Code
// resumes the predecessor's session ("Resume session" plugin) instead of starting from zero.

describe("continuing a finished job", () => {
  const stack = new Stack();

  beforeAll(async () => {
    await stack.start();
  });

  afterAll(async () => {
    await stack.stop();
  });

  it("a reply in the job's thread resumes the session on the same branch and pull request", async () => {
    const { github, llm } = stack.rig;
    const project = await stack.project("Notes", { "README.md": "# Notes\n" });
    llm.script({
      match: "Create the notes page",
      steps: [
        { kind: "bash", command: "echo 'v1' > notes.html" },
        { kind: "text", text: "Created notes.html. Shall I add a title too?" },
        // Second turn after the reply: the resumed conversation continues here.
        { kind: "bash", command: "echo 'v2 with title' > notes.html" },
      ],
      finalText: "Added the title.",
    });
    await stack.post(project, "@dev Create the notes page");
    const first = await stack.jobUntil(project, "Create the notes page", ["succeeded", "failed"]);
    expect(first.status, `${first.error ?? ""}\n${stack.rig.logger.lines.join("\n")}`).toBe("succeeded");
    const pull = await until("the pull request", () => github.pulls.find((candidate) => candidate.repo === project.repo && candidate.head === first.branch));

    await stack.post(project, "Yes, add the title", first.threadRootMessageId);
    const continuation = await until("the continuation", async () => (await stack.jobs(project)).find((job) => job.number !== first.number && !job.coordinator && ["succeeded", "failed"].includes(job.status)), 90_000);
    expect(continuation.status, `${continuation.error ?? ""}\n${stack.rig.logger.lines.join("\n")}`).toBe("succeeded");
    expect(continuation.branch).toBe(first.branch);
    expect(github.fileAt(project.repo, first.branch, "notes.html")).toBe("v2 with title\n");
    expect(github.pulls.filter((candidate) => candidate.repo === project.repo)).toEqual([pull]);
    // Resumed, not restarted: the model saw the first conversation (step 2 of the original script) and the reply.
    const resumed = llm.callsOf("Create the notes page").filter((call) => call.step >= 2);
    expect(resumed.length).toBeGreaterThanOrEqual(1);
    // Same agent, resumed session: the short prompt, not the team prompt and the notes again.
    const prompt = resumed[0]?.userText ?? "";
    expect(prompt).toContain(`This is job #${String(continuation.number)} now.`);
    expect(prompt).toContain("still apply");
    expect(prompt).not.toContain("hello-orca tools:");
    const threadTexts = (await stack.messages(project, `?threadId=${first.threadRootMessageId}`)).messages.map((message) => message.body);
    expect(threadTexts.some((text) => text.includes(`Continuing #${String(first.number)} as #${String(continuation.number)}`))).toBe(true);
  });
});
