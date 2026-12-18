import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Stack, until } from "../src/stack.js";

// Server, host, Claude Code and git together: a chat message becomes a job, the job a pull request, and auto-merge
// merges it only once the checks are green.

describe("chat to merged pull request", () => {
  const stack = new Stack();

  beforeAll(async () => {
    await stack.start();
  });

  afterAll(async () => {
    await stack.stop();
  });

  it("auto-merge waits for pending checks and merges once they are green", async () => {
    const { github, llm } = stack.rig;
    const project = await stack.project("Shop", { "index.html": "<h1>Shop</h1>\n" }, { autoMerge: true, mergeMethod: "merge" });
    github.defaultChecks = [{ name: "ci", status: "IN_PROGRESS", conclusion: null }];
    llm.script({ match: "Add the footer", steps: [{ kind: "bash", command: "echo '<footer>e2e</footer>' > footer.html" }], finalText: "Footer added." });

    await stack.post(project, "@dev Add the footer");
    const job = await stack.jobUntil(project, "Add the footer", ["succeeded", "failed"]);
    expect(job.status, `${job.error ?? ""}\n${stack.rig.logger.lines.join("\n")}`).toBe("succeeded");
    const pull = await until("the pull request", () => github.pulls.find((candidate) => candidate.repo === project.repo && candidate.head === job.branch));
    expect(pull.state).toBe("OPEN");

    // Checks still running: several auto-merge rounds pass without a merge.
    await new Promise((done) => setTimeout(done, 4000));
    expect(pull.state).toBe("OPEN");
    expect(github.ghCalls.some((call) => call[1] === "merge")).toBe(false);
    expect(github.fileAt(project.repo, "main", "footer.html")).toBeUndefined();

    github.setChecks(pull.number, [{ name: "ci", status: "COMPLETED", conclusion: "SUCCESS" }]);
    await until("the merge", () => (pull.state === "MERGED" ? true : undefined), 30_000);
    expect(pull.mergeMethod).toBe("merge");
    expect(github.fileAt(project.repo, "main", "footer.html")).toBe("<footer>e2e</footer>\n");
    const merged = await stack.jobUntil(project, "Add the footer", ["succeeded"]);
    await until("the change set to be merged", async () => ((await stack.jobUntil(project, "Add the footer", ["succeeded"])).changeSetStatus === "merged" ? true : undefined), 15_000);
    expect(merged.number).toBe(job.number);
  });

  it("auto-merge does not merge red checks and says so in the job's thread", async () => {
    const { github, llm } = stack.rig;
    const project = await stack.project("Blog", { "index.html": "<h1>Blog</h1>\n" }, { autoMerge: true });
    github.defaultChecks = [{ name: "ci", status: "IN_PROGRESS", conclusion: null }];
    llm.script({ match: "Break the build", steps: [{ kind: "bash", command: "echo broken > broken.txt" }] });
    await stack.post(project, "@dev Break the build");
    const job = await stack.jobUntil(project, "Break the build", ["succeeded", "failed"]);
    expect(job.status).toBe("succeeded");
    const pull = await until("the pull request", () => github.pulls.find((candidate) => candidate.repo === project.repo && candidate.head === job.branch));
    github.setChecks(pull.number, [{ name: "ci", status: "COMPLETED", conclusion: "FAILURE" }]);
    const note = await until(
      "a note about the red checks",
      // The note belongs to the work: it is in the job's thread, not a new entry in the main channel.
      async () => (await stack.messages(project, `?threadId=${job.threadRootMessageId}`)).messages.find((message) => /check/i.test(message.body) && message.body.includes(`#${String(job.number)}`)),
      30_000,
    );
    expect(note.body).toMatch(/check/i);
    expect(pull.state).toBe("OPEN");
    expect(github.fileAt(project.repo, "main", "broken.txt")).toBeUndefined();
  });
});
