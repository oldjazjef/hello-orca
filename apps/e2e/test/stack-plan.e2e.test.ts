import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Stack, until } from "../src/stack.js";

// The coordinator plans (real `propose_plan` tool call over the runner MCP server), the plan's jobs run in order on one
// shared branch, the dependent job sees its predecessors' work, and auto-merge merges the one pull request once the plan
// is done.

describe("coordinator plan", () => {
  const stack = new Stack();

  beforeAll(async () => {
    await stack.start();
  });

  afterAll(async () => {
    await stack.stop();
  });

  it("runs a plan with dependencies to one merged pull request", async () => {
    const { github, llm } = stack.rig;
    const project = await stack.project("Landing", { "README.md": "# Landing\n" }, { autoMerge: true, mergeMethod: "squash" });
    github.defaultChecks = [];
    llm.script({
      match: "Plan the landing page",
      once: true,
      steps: [
        {
          kind: "tool",
          name: "mcp__orca__propose_plan",
          input: {
            summary: "Hero and footer in parallel, then assemble.",
            tasks: [
              { key: "hero", target: "dev", instruction: "Build the hero section" },
              { key: "footer", target: "dev", instruction: "Build the page footer" },
              { key: "page", target: "dev", instruction: "Assemble the landing page", dependsOn: ["hero", "footer"] },
            ],
          },
        },
      ],
      finalText: "Plan proposed.",
    });
    llm.script({ match: "Build the hero section", steps: [{ kind: "bash", command: "echo '<section>hero</section>' > hero.html" }] });
    llm.script({ match: "Build the page footer", steps: [{ kind: "bash", command: "echo '<footer>footer</footer>' > footer.html" }] });
    llm.script({ match: "Assemble the landing page", steps: [{ kind: "bash", command: "cat hero.html footer.html > index.html" }] });

    await stack.post(project, "Plan the landing page");
    const page = await stack.jobUntil(project, "Assemble the landing page", ["succeeded", "failed"], 60_000);
    expect(page.status, `${page.error ?? ""}\n${stack.rig.logger.lines.join("\n")}`).toBe("succeeded");
    const jobs = await stack.jobs(project);
    const planJobs = jobs.filter((job) => !job.coordinator);
    expect(planJobs.map((job) => job.status).sort()).toEqual(["succeeded", "succeeded", "succeeded"]);
    // One branch, one pull request for the whole plan.
    expect(new Set(planJobs.map((job) => job.branch)).size).toBe(1);
    const pulls = github.pulls.filter((pull) => pull.repo === project.repo);
    expect(pulls).toHaveLength(1);
    await until("the plan's merge", () => (pulls[0]?.state === "MERGED" ? true : undefined), 60_000);
    expect(pulls[0]?.mergeMethod).toBe("squash");
    expect(github.fileAt(project.repo, "main", "index.html")).toBe("<section>hero</section>\n<footer>footer</footer>\n");
  });
});
