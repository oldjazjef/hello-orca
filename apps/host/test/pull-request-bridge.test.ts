import { describe, expect, it } from "vitest";
import type { ExecProcess, ExecResult } from "../src/container-exec.js";
import type { GitSidecar } from "../src/git-sidecar.js";
import { closePullRequestArgv, listPullRequestsArgv, PullRequestBridge, resolveRepository } from "../src/pull-request-bridge.js";

const REPOS = [{ alias: "app", url: "https://github.com/acme/app.git" }];

class FakeSidecar implements GitSidecar {
  readonly calls: { runnerId: string | undefined; argv: readonly string[] }[] = [];
  constructor(private readonly result: ExecResult) {}
  start(runnerId: string | undefined, argv: readonly string[]): ExecProcess {
    this.calls.push({ runnerId, argv });
    return { finished: Promise.resolve(this.result), kill: () => undefined };
  }
}

describe("Pull request tools", () => {
  it("builds gh arguments without a shell and without deleting the branch", () => {
    expect(listPullRequestsArgv("acme/app", "open", 30)).toEqual(["gh", "pr", "list", "--repo", "acme/app", "--state", "open", "--limit", "30", "--json", "number,title,state,headRefName,baseRefName,url,isDraft,updatedAt"]);
    expect(closePullRequestArgv("acme/app", 7, "Already in main.")).toEqual(["gh", "pr", "close", "7", "--repo", "acme/app", "--comment", "Already in main."]);
    expect(closePullRequestArgv("acme/app", 7, undefined)).not.toContain("--delete-branch");
  });

  it("picks the only repository, requires an alias for several and rejects unknown ones", () => {
    expect(resolveRepository(REPOS, undefined)).toEqual({ repo: "acme/app", alias: "app" });
    const two = [...REPOS, { alias: "web", url: "git@github.com:acme/web.git" }];
    const errorOf = (result: ReturnType<typeof resolveRepository>): string => ("error" in result ? result.error : "");
    expect(errorOf(resolveRepository(two, undefined))).toContain("app, web");
    expect(resolveRepository(two, "web")).toEqual({ repo: "acme/web", alias: "web" });
    expect(errorOf(resolveRepository(two, "other"))).toContain("Unknown repository");
    expect(errorOf(resolveRepository([], undefined))).not.toBe("");
  });

  it("lists pull requests in the sidecar without a runner volume", async () => {
    const pr = { number: 116, title: "Fix", state: "OPEN", headRefName: "orca/plan-35", baseRefName: "main", url: "https://github.com/acme/app/pull/116", isDraft: false, updatedAt: "2026-12-09T10:00:00Z" };
    const git = new FakeSidecar({ exitCode: 0, stdout: JSON.stringify([pr]), stderr: "" });
    const bridge = new PullRequestBridge({ git: () => git });
    const outcome = await bridge.handle({ tool: "list_pull_requests", input: { state: "open", limit: 30 } }, REPOS);
    expect(outcome).toEqual({ ok: true, result: { tool: "list_pull_requests", repository: "app", pullRequests: [pr] } });
    expect(git.calls[0]?.runnerId).toBeUndefined();
  });

  it("closes a pull request and reports gh errors with a login hint", async () => {
    const ok = new FakeSidecar({ exitCode: 0, stdout: "", stderr: "" });
    expect(await new PullRequestBridge({ git: () => ok }).handle({ tool: "close_pull_request", input: { number: 91, comment: "Replaced by #119." } }, REPOS)).toEqual({
      ok: true,
      result: { tool: "close_pull_request", repository: "app", number: 91 },
    });
    const denied = new FakeSidecar({ exitCode: 1, stdout: "", stderr: "To get started with GitHub CLI, please run: gh auth login" });
    const outcome = await new PullRequestBridge({ git: () => denied }).handle({ tool: "close_pull_request", input: { number: 91 } }, REPOS);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? "" : outcome.error).toContain("Agent sign-ins");
  });

  it("answers with an error when no sidecar is available", async () => {
    const outcome = await new PullRequestBridge({ git: () => undefined }).handle({ tool: "list_pull_requests", input: { state: "all", limit: 5 } }, REPOS);
    expect(outcome.ok).toBe(false);
  });
});
