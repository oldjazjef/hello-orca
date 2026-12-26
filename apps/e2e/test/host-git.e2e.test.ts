import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_JOB_HARNESS, type RepositorySpec } from "@orca/protocol";
import { runnerVolumes } from "../../host/src/docker.js";
import { HostRig, outputOf } from "../src/host-rig.js";

// The host's job executor with real git (worktrees, merges, pushes through the real sidecar script to a git server) and
// real Claude Code against a mock model. These are the paths that unit tests only cover with a scripted fake exec.

describe("jobs on real git", () => {
  const rig = new HostRig();
  const repo = "e2e/app";
  let repositories: RepositorySpec[];
  let runnerId: string;

  beforeAll(async () => {
    await rig.start();
    const url = rig.github.createRepo(repo, { "README.md": "# App\n", "src/greeting.txt": "hello\n" });
    repositories = [{ alias: "app", url, defaultBranch: "main" }];
    runnerId = await rig.startRunner(repositories);
  });

  afterAll(async () => {
    await rig.stop();
  });

  /** Runs a job whose agent runs one shell command; fails the test with the job's output if the status differs. */
  async function runCommand(instruction: string, command: string, overrides: Parameters<HostRig["job"]>[3] = {}, expected = "succeeded") {
    rig.llm.script({ match: instruction, steps: [{ kind: "bash", command }], finalText: `Did: ${instruction}` });
    const job = rig.job(runnerId, repositories, instruction, overrides);
    const run = await rig.run(job);
    expect(run.result.status, `${run.result.error ?? ""}\n${outputOf(run.reports)}`).toBe(expected);
    return { job, ...run };
  }

  it("commits the agent's change, pushes the branch and opens a pull request", async () => {
    const { job, result } = await runCommand("Write the first feature", "echo 'feature one' > feature.txt");
    expect(result.summary).toContain("Did: Write the first feature");
    expect(rig.github.fileAt(repo, job.branch, "feature.txt")).toBe("feature one\n");
    expect(rig.github.log(repo, job.branch)[0]).toBe(`Orca-Job #${String(job.jobNumber)}: Write the first feature`);
    expect(result.repositories[0]).toMatchObject({ alias: "app", pushed: true, commitCount: 1, pullRequestUrl: `https://github.com/${repo}/pull/1` });
    expect(rig.github.pulls[0]).toMatchObject({ head: job.branch, base: "main", state: "OPEN" });
    // The model really got the tool result of the command from Claude Code.
    expect(rig.llm.callsOf("Write the first feature")).toHaveLength(2);
  });

  it("merges the branches of the predecessor jobs before the agent starts", async () => {
    const first = await runCommand("Predecessor A", "echo a > a.txt");
    const second = await runCommand("Predecessor B", "echo b > b.txt");
    // The agent of the dependent job sees both predecessors' files in its worktree.
    const { job } = await runCommand("Dependent C", "test -f a.txt && test -f b.txt && cat a.txt b.txt > c.txt", { baseBranches: [first.job.branch, second.job.branch] });
    expect(rig.github.fileAt(repo, job.branch, "c.txt")).toBe("a\nb\n");
    expect(rig.github.log(repo, job.branch).some((subject) => subject.startsWith("Merge remote-tracking branch 'origin/orca/job-"))).toBe(true);
  });

  it("fails the job with a clear message when predecessor branches conflict, and the runner stays usable", async () => {
    const left = await runCommand("Left edit", "echo left > src/greeting.txt");
    const right = await runCommand("Right edit", "echo right > src/greeting.txt");
    rig.llm.script({ match: "After the conflict", steps: [{ kind: "bash", command: "echo never > never.txt" }] });
    const conflicted = await rig.run(rig.job(runnerId, repositories, "After the conflict", { baseBranches: [left.job.branch, right.job.branch] }));
    expect(conflicted.result.status).toBe("failed");
    expect(conflicted.result.error).toContain(`The predecessor job's branch "${right.job.branch}" cannot be merged`);
    // The agent never ran, and nothing was pushed.
    expect(rig.llm.callsOf("After the conflict")).toHaveLength(0);
    expect(conflicted.result.repositories.every((repository) => !repository.pushed)).toBe(true);
    await runCommand("Still works after the conflict", "echo ok > ok.txt");
  });

  it("continues an existing branch (follow-up task) and reuses its open pull request", async () => {
    const original = await runCommand("Original task", "echo v1 > followup.txt");
    const pullsBefore = rig.github.pulls.length;
    const { result } = await runCommand("Follow-up task", "test \"$(cat followup.txt)\" = v1 && echo v2 > followup.txt", { branch: original.job.branch, existingBranch: true });
    expect(rig.github.fileAt(repo, original.job.branch, "followup.txt")).toBe("v2\n");
    expect(rig.github.pulls).toHaveLength(pullsBefore);
    expect(result.repositories[0]?.pullRequestUrl).toBe(original.result.repositories[0]?.pullRequestUrl);
  });

  it("lets parallel jobs of one plan push to the shared branch without losing a commit", async () => {
    const branch = "orca/plan-7";
    rig.llm.script({ match: "Plan part one", steps: [{ kind: "bash", command: "sleep 1; echo one > plan-one.txt" }] });
    rig.llm.script({ match: "Plan part two", steps: [{ kind: "bash", command: "sleep 1; echo two > plan-two.txt" }] });
    const one = rig.job(runnerId, repositories, "Plan part one", { branch });
    const two = rig.job(runnerId, repositories, "Plan part two", { branch });
    const reports: Parameters<Parameters<typeof rig.jobs.assign>[1]>[0][] = [];
    await rig.jobs.assign(one, (message) => reports.push(message));
    await rig.jobs.assign(two, (message) => reports.push(message));
    await rig.jobs.drain();
    const results = reports.filter((message) => message.type === "jobResult");
    expect(results.map((message) => message.status), outputOf(reports)).toEqual(["succeeded", "succeeded"]);
    expect(rig.github.fileAt(repo, branch, "plan-one.txt")).toBe("one\n");
    expect(rig.github.fileAt(repo, branch, "plan-two.txt")).toBe("two\n");
    expect(rig.github.pulls.filter((pull) => pull.head === branch)).toHaveLength(1);
  });

  it("runs the verify command and gives the agent a repair round when it is red", async () => {
    rig.llm.script({
      match: "Make the check pass",
      steps: [
        { kind: "bash", command: "echo draft > draft.txt" },
        { kind: "text", text: "First attempt done." },
        // Repair round (same session, resumed): now the file the check wants.
        { kind: "bash", command: "echo fixed > verified.txt" },
      ],
      finalText: "Fixed it.",
    });
    const job = rig.job(runnerId, repositories, "Make the check pass", {
      harness: { ...DEFAULT_JOB_HARNESS, browser: false, verify: { command: "test -f verified.txt", maxRepairRounds: 1, failIfRed: true, timeoutSec: 30 } },
    });
    const { result, reports } = await rig.run(job);
    expect(result.status, `${result.error ?? ""}\n${outputOf(reports)}`).toBe("succeeded");
    expect(result.verify).toMatchObject({ ok: true, repairRounds: 1 });
    expect(rig.github.fileAt(repo, job.branch, "verified.txt")).toBe("fixed\n");
    // The repair prompt reached the model with the failing command.
    expect(rig.llm.callsOf("Make the check pass").length).toBeGreaterThanOrEqual(4);
  });

  it("saves the work of a running job when its runner is stopped, and the next runner continues with it", async () => {
    const stopped = await rig.startRunner(repositories);
    rig.llm.script({
      match: "Interrupted task",
      steps: [{ kind: "bash", command: "echo committed > committed.txt && git add -A && git commit -qm half && echo open > open.txt && sleep 60" }],
    });
    const job = rig.job(stopped, repositories, "Interrupted task");
    const reports: Parameters<Parameters<typeof rig.jobs.assign>[1]>[0][] = [];
    await rig.jobs.assign(job, (message) => reports.push(message));
    const worktree = join(rig.docker.volumePath(runnerVolumes(stopped).work), `job-${String(job.jobNumber)}`, "app");
    await vi.waitFor(
      () => {
        expect(existsSync(join(worktree, "open.txt"))).toBe(true);
      },
      { timeout: 60_000, interval: 200 },
    );

    await rig.manager.handleStop(stopped);

    // No result: the server queued the job again itself. The volumes are gone, the work is on the rescue branch.
    expect(reports.filter((message) => message.type === "jobResult")).toHaveLength(0);
    expect(existsSync(worktree)).toBe(false);
    const rescued = `orca/rescue/${rig.projectId.slice(0, 8)}/job-${String(job.jobNumber)}`;
    expect(rig.github.fileAt(repo, rescued, "committed.txt"), rig.logger.lines.join("\n")).toBe("committed\n");
    expect(rig.github.fileAt(repo, rescued, "open.txt")).toBe("open\n");

    rig.llm.script({ match: "Interrupted task", steps: [{ kind: "bash", command: "cat committed.txt open.txt > done.txt" }] });
    const again = await rig.run({ ...job, runnerId });
    expect(again.result.status, `${again.result.error ?? ""}\n${outputOf(again.reports)}`).toBe("succeeded");
    expect(rig.github.fileAt(repo, job.branch, "done.txt")).toBe("committed\nopen\n");
  });

  it("pushes nothing extra when a runner without unpublished work is stopped", async () => {
    const idle = await rig.startRunner(repositories);
    const job = rig.job(idle, repositories, "Published task");
    rig.llm.script({ match: "Published task", steps: [{ kind: "bash", command: "echo p > published.txt" }] });
    expect((await rig.run(job)).result.status).toBe("succeeded");
    await rig.manager.handleStop(idle);
    expect(rig.logger.lines.filter((line) => line.includes(`${idle}: unpublished`))).toEqual([]);
    expect(existsSync(rig.docker.volumePath(runnerVolumes(idle).project))).toBe(false);
  });

  it("keeps the uncommitted work of a failed run and continues with it when the job runs again", async () => {
    rig.llm.script({ match: "Broken run", steps: [{ kind: "bash", command: "echo half > half.txt" }] });
    const job = rig.job(runnerId, repositories, "Broken run", { harness: { ...DEFAULT_JOB_HARNESS, verify: { command: "false", timeoutSec: 30, maxRepairRounds: 0, failIfRed: true } } });
    const first = await rig.run(job);
    expect(first.result.status).toBe("failed");
    const rescued = `orca/rescue/${rig.projectId.slice(0, 8)}/job-${String(job.jobNumber)}`;
    expect(rig.github.fileAt(repo, rescued, "half.txt"), outputOf(first.reports)).toBe("half\n");

    rig.llm.script({ match: "Broken run", steps: [{ kind: "bash", command: "cat half.txt > whole.txt" }] });
    const again = await rig.run({ ...job, jobId: randomUUID(), harness: DEFAULT_JOB_HARNESS });
    expect(again.result.status, `${again.result.error ?? ""}\n${outputOf(again.reports)}`).toBe("succeeded");
    expect(rig.github.fileAt(repo, job.branch, "whole.txt")).toBe("half\n");
  });
});

describe("Codex on an OpenAI-compatible endpoint (the Ollama path)", () => {
  const rig = new HostRig();
  let repositories: RepositorySpec[];
  let runnerId: string;

  beforeAll(async () => {
    await rig.start();
    const url = rig.github.createRepo("e2e/codex", { "README.md": "# Codex\n" });
    repositories = [{ alias: "app", url, defaultBranch: "main" }];
    runnerId = await rig.startRunner(repositories);
  });

  afterAll(async () => {
    await rig.stop();
  });

  it("runs Codex against the endpoint, commits and pushes its change", async () => {
    rig.llm.script({ match: "Codex writes the file", steps: [{ kind: "bash", command: "echo 'from codex' > codex.txt" }], finalText: "Wrote codex.txt." });
    const job = rig.job(runnerId, repositories, "Codex writes the file", { capability: "codex", provider: { kind: "openai_compatible", baseUrl: `${rig.llmUrl}/v1` } });
    const { result, reports } = await rig.run(job);
    expect(result.status, `${result.error ?? ""}\n${outputOf(reports)}`).toBe("succeeded");
    expect(result.summary).toContain("Wrote codex.txt.");
    expect(rig.github.fileAt("e2e/codex", job.branch, "codex.txt")).toBe("from codex\n");
    const calls = rig.llm.callsOf("Codex writes the file");
    expect(calls.every((call) => call.api === "openai" && call.model === job.model)).toBe(true);
    expect(calls[1]?.toolResults.join("\n")).not.toMatch(/error|denied/i);
  });
});
