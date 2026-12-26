import { describe, expect, it } from "vitest";
import type { AgentPermissions, JobReportMessage, JobResultMessage } from "@orca/protocol";
import { dockerExecArgs } from "../src/container-exec.js";
import type { EgressView } from "../src/egress.js";
import { DockerJobExecutor } from "../src/docker-job-executor.js";
import { DEFAULT_JOB_EXECUTOR_CONFIG, type JobExecutorConfig } from "../src/job-config.js";
import { type Script, FakeAgents, FakeExec, FakeGit, JOB_ID, assignment, outputTexts } from "./fakes-job.js";
import { RUNNER_A, silentLogger } from "./fakes.js";

const CONTAINER = `orca-runner-${RUNNER_A}`;
const CONFIG: JobExecutorConfig = { ...DEFAULT_JOB_EXECUTOR_CONFIG, outputBatchIntervalMs: 50, killGraceMs: 100 };

const SUCCESS_LINES = [
  '{"type":"system","subtype":"init","session_id":"s"}',
  '{"type":"assistant","message":{"content":[{"type":"text","text":"I change the file."},{"type":"tool_use","name":"Edit","input":{"file_path":"a.ts"}}]}}',
  '{"type":"rate_limit_event","x":1}',
  '{"type":"result","subtype":"success","is_error":false,"result":"The function is there.","num_turns":2}',
];

const CODEX_LINES = [
  '{"type":"thread.started","thread_id":"t"}',
  '{"type":"turn.started"}',
  '{"type":"item.started","item":{"id":"i1","type":"command_execution","command":"ls"}}',
  '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"The file is changed."}}',
  '{"type":"turn.completed","usage":{"input_tokens":1}}',
];

/** Script for a run: git commands succeed, `claude` delivers `claude`, `gh` behavior and commit count are controllable. */
interface Scenario {
  /** An earlier run left work behind (a ref in the clone). */
  readonly wip?: boolean;
  /** A removed runner saved work of this job. */
  readonly rescued?: boolean;
  readonly claude?: Script;
  /** Responses of Claude's runs in order; after that every run delivers `claude`. */
  readonly claudeSequence?: readonly Script[];
  readonly codex?: Script;
  readonly dirty?: boolean;
  readonly ahead?: string;
  readonly pushExit?: number;
  readonly ghAuthExit?: number;
  readonly prStdout?: string;
  readonly prExit?: number;
  readonly failFetch?: boolean;
  /** Branches that do not exist on the remote in the repository (`rev-parse` fails). */
  readonly missingRemote?: readonly string[];
  /** Does the job's branch already exist on the remote (plan, follow-up task)? Default: no. */
  readonly branchPublished?: boolean;
  readonly mergeConflict?: boolean;
  /** Output of `gh pr list --head` (open PRs of the branch); default: none. */
  readonly openPrs?: string;
  /** Responses of the push attempts in order; after that every push succeeds. */
  readonly pushSequence?: readonly Script[];
  /** Responses of the checks (verify loop) in order; after that every check is green. */
  readonly verifySequence?: readonly Script[];
  /** Output of the probe that detects the checks of a repository. */
  readonly probe?: string;
}

const START = "1".repeat(40);

function scriptFor(scenario: Scenario): (argv: readonly string[]) => Script {
  const pushes = [...(scenario.pushSequence ?? [])];
  const checks = [...(scenario.verifySequence ?? [])];
  const claudeRuns = [...(scenario.claudeSequence ?? [])];
  return (argv) => {
    if (argv[0] === "timeout") {
      return checks.shift() ?? { exitCode: 0 };
    }
    if (argv[0] === "sh" && (argv[2] ?? "").includes("file:$f")) {
      return { stdout: scenario.probe ?? "" };
    }
    if (argv.includes("claude")) {
      return claudeRuns.shift() ?? scenario.claude ?? { lines: SUCCESS_LINES };
    }
    if (argv.includes("codex")) {
      return scenario.codex ?? { lines: CODEX_LINES };
    }
    if ((argv.includes("fetch") || argv[0] === "mirror-sync") && scenario.failFetch === true) {
      return { exitCode: 128, stderr: "fatal: could not read from remote repository" };
    }
    if (argv[0] === "test") {
      return { exitCode: 1 };
    }
    if (argv.includes("rev-parse") && argv.includes("--verify")) {
      if (argv.some((arg) => arg.startsWith("refs/orca/wip/"))) {
        return { exitCode: scenario.wip === true ? 0 : 1 };
      }
      if (argv.some((arg) => arg.startsWith("refs/remotes/origin/orca/rescue/"))) {
        return { exitCode: scenario.rescued === true ? 0 : 1 };
      }
      const missing = [...(scenario.missingRemote ?? []), ...(scenario.branchPublished === true ? [] : ["orca/job-142"])];
      return { exitCode: missing.some((branch) => argv.includes(`refs/remotes/origin/${branch}`)) ? 1 : 0 };
    }
    if (argv.includes("rev-parse") && argv.includes("HEAD")) {
      return { stdout: `${START}\n` };
    }
    if (argv.includes("merge") && !argv.includes("--abort") && scenario.mergeConflict === true) {
      return { exitCode: 1, stdout: "CONFLICT (content): Merge conflict in a.ts" };
    }
    if (argv.includes("status") && argv.includes("--porcelain")) {
      return { stdout: scenario.dirty === false ? "" : " M a.ts\n" };
    }
    if (argv.includes("rev-list")) {
      return { stdout: `${scenario.ahead ?? "1"}\n` };
    }
    if (argv.includes("push")) {
      const next = pushes.shift();
      if (next !== undefined) {
        return next;
      }
      return { exitCode: scenario.pushExit ?? 0, stderr: scenario.pushExit === undefined ? "" : "fatal: Authentication failed" };
    }
    if (argv[0] === "gh" && argv[1] === "pr" && argv[2] === "list") {
      return { stdout: scenario.openPrs ?? "[]" };
    }
    if (argv[0] === "gh" && argv[1] === "auth") {
      return { exitCode: scenario.ghAuthExit ?? 1 };
    }
    if (argv[0] === "gh" && argv[1] === "pr") {
      return { exitCode: scenario.prExit ?? 0, stdout: scenario.prStdout ?? "https://github.com/owner/app/pull/7\n" };
    }
    return { exitCode: 0 };
  };
}

function setup(scenario: Scenario = {}, config: JobExecutorConfig = CONFIG) {
  const exec = new FakeExec(scriptFor(scenario));
  const git = new FakeGit(scriptFor(scenario));
  const agents = new FakeAgents();
  const executor = new DockerJobExecutor({ exec, git, config, logger: silentLogger(), agents });
  const sent: JobReportMessage[] = [];
  return { exec, git, agents, executor, sent, send: (message: JobReportMessage) => sent.push(message) };
}

function resultOf(sent: readonly JobReportMessage[]): JobResultMessage {
  const found = sent.find((message): message is JobResultMessage => message.type === "jobResult");
  if (found === undefined) {
    throw new Error("No jobResult sent");
  }
  return found;
}

async function runJob(scenario: Scenario, overrides: Parameters<typeof assignment>[0] = {}) {
  const env = setup(scenario);
  await env.executor.assign(assignment(overrides), env.send);
  await env.executor.drain();
  return env;
}

describe("DockerJobExecutor: success with changes", () => {
  it("creates the worktree, starts Claude, commits, pushes and delivers the compare link without a PR", async () => {
    const { exec, git, sent } = await runJob({});
    const result = resultOf(sent);
    expect(result).toEqual({
      type: "jobResult",
      jobId: JOB_ID,
      status: "succeeded",
      summary: "The function is there.",
      sessionId: "s",
      repositories: [
        {
          alias: "app",
          branch: "orca/job-142",
          pushed: true,
          commitCount: 1,
          compareUrl: "https://github.com/owner/app/compare/main...orca/job-142?expand=1",
        },
      ],
    });
    expect(sent[0]).toEqual({ type: "jobStatus", jobId: JOB_ID, status: "running" });

    // All commands run in the right container; git with fixed arguments.
    expect(exec.calls.every((call) => call.container === CONTAINER)).toBe(true);
    const add = exec.callsWith("worktree").find((call) => call.argv.includes("-B"));
    expect(add?.argv).toEqual(["git", "-C", "/project/app", "worktree", "add", "-B", "orca/job-142", "/work/job-142/app", "origin/main"]);
    const commit = exec.callsWith("commit")[0];
    expect(commit?.argv.slice(-4)).toEqual(["-m", "Orca-Job #142: Add a function", "-m", "Orca-Job: #142"]);
    // Network and credentials only in the git sidecar: mirror update before the agent's fetch, push with URL and job number.
    expect(git.callsOf("mirror-sync")[0]).toEqual({ runnerId: RUNNER_A, argv: ["mirror-sync", "app", "https://github.com/owner/app.git", "main"] });
    expect(git.callsOf("push")).toEqual([{ runnerId: RUNNER_A, argv: ["push", "142", "app", "https://github.com/owner/app.git", "orca/job-142"] }]);
    expect(exec.callsWith("push")).toHaveLength(0);
    expect(exec.callsWith("fetch")[0]?.argv).toEqual(["env", "GIT_TERMINAL_PROMPT=0", "git", "-C", "/project/app", "fetch", "origin"]);
    // Cleanup: leftover processes ended first, then worktree removed, branch stays (no branch -D).
    const calls = exec.calls.map((call) => call.argv);
    const ended = calls.findIndex((argv) => argv[2]?.includes("leftovers") === true && argv.at(-1) === "/work/job-142");
    expect(ended).toBeGreaterThan(-1);
    expect(calls.findIndex((argv) => argv.includes("remove"))).toBeGreaterThan(ended);
    expect(exec.callsWith("remove").length).toBe(1);
    expect(exec.calls.some((call) => call.argv.includes("-D"))).toBe(false);
  });

  it("starts Claude in the worktree with the arguments from job-plan, without shell interpolation of the prompt", async () => {
    const { exec } = await runJob({});
    const launch = exec.calls.find((call) => call.argv.includes("claude"));
    expect(launch?.cwd).toBe("/work/job-142/app");
    expect(launch?.argv.slice(0, 4)).toEqual(["setsid", "-w", "sh", "-c"]);
    expect(launch?.argv).toContain("--output-format");
    expect(launch?.argv).toContain("acceptEdits");
    const prompt = launch?.argv.at(-1) ?? "";
    expect(prompt).toContain("Team prompt");
    expect(prompt).toContain("Orca-Job: #142");
  });

  it("streams text, tools and status; unknown events appear as status", async () => {
    const { sent } = await runJob({});
    const texts = outputTexts(sent);
    expect(texts).toContain("Session started.");
    expect(texts).toContain("I change the file.");
    expect(texts.some((text) => text.startsWith('Edit {"file_path"'))).toBe(true);
    expect(texts).toContain("Event \"rate_limit_event\"");
    const seqs = sent.flatMap((message) => (message.type === "jobOutput" ? [message.seq] : []));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });
});

describe("DockerJobExecutor: Commit, Push und PR (FR-MERGE-01)", () => {
  it("creates no PR and no push if there are no changes", async () => {
    const { exec, sent } = await runJob({ dirty: false, ahead: "0" });
    expect(resultOf(sent).repositories).toEqual([{ alias: "app", branch: "orca/job-142", pushed: false, commitCount: 0 }]);
    expect(exec.callsWith("commit")).toHaveLength(0);
    expect(exec.callsWith("push")).toHaveLength(0);
    expect(exec.callsWith("pr")).toHaveLength(0);
  });

  it("creates a PR and omits the compare link if gh is available and signed in", async () => {
    const { exec, git, sent } = await runJob({ ghAuthExit: 0 });
    const [entry] = resultOf(sent).repositories;
    expect(entry).toEqual({ alias: "app", branch: "orca/job-142", pushed: true, commitCount: 1, pullRequestUrl: "https://github.com/owner/app/pull/7" });
    // gh runs in the sidecar without volumes and without a checkout, with --repo from the URL.
    const list = git.calls.find((call) => call.argv[1] === "pr" && call.argv[2] === "list");
    expect(list).toEqual({ runnerId: undefined, argv: ["gh", "pr", "list", "--repo", "owner/app", "--head", "orca/job-142", "--state", "open", "--json", "url", "--limit", "1"] });
    const pr = git.calls.find((call) => call.argv[2] === "create");
    expect(pr?.runnerId).toBeUndefined();
    expect(pr?.argv.slice(0, 8)).toEqual(["gh", "pr", "create", "--repo", "owner/app", "--head", "orca/job-142", "--base"]);
    expect(exec.calls.some((call) => call.argv[0] === "gh")).toBe(false);
  });

  it("reports a failed PR call with the compare link as a fallback", async () => {
    const { sent } = await runJob({ ghAuthExit: 0, prExit: 1, prStdout: "" });
    const result = resultOf(sent);
    expect(result.status).toBe("succeeded");
    const [entry] = result.repositories;
    expect(entry?.pullRequestUrl).toBeUndefined();
    expect(entry?.compareUrl).toContain("/compare/main...orca/job-142");
    expect(entry?.error).toContain("Pull request could not be created");
  });

  it("produces only the compare link for a non-GitHub remote, even if gh were signed in", async () => {
    const { exec, sent } = await runJob({ ghAuthExit: 0 }, { repositories: [{ alias: "app", url: "https://gitlab.com/team/app.git", defaultBranch: "main" }] });
    expect(resultOf(sent).repositories[0]).toMatchObject({
      pushed: true,
      compareUrl: "https://gitlab.com/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=orca%2Fjob-142&merge_request%5Btarget_branch%5D=main",
    });
    expect(exec.callsWith("pr")).toHaveLength(0);
  });

  it("marks a repository with a failed push as an error and the job as failed", async () => {
    const { sent } = await runJob({ pushExit: 1 });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.repositories[0]).toMatchObject({ pushed: false, commitCount: 1 });
    expect(result.repositories[0]?.error).toContain("Push failed");
    expect(result.error).toContain("app");
  });
});

describe("DockerJobExecutor: expired login", () => {
  const EXPIRED = ['{"type":"result","subtype":"success","is_error":true,"result":"Failed to authenticate: OAuth session expired and could not be refreshed"}'];

  function withLogins() {
    const calls: string[] = [];
    const logins = {
      prepare: (container: string) => {
        calls.push(`prepare ${container}`);
        return Promise.resolve();
      },
      collect: (container: string) => {
        calls.push(`collect ${container}`);
        return Promise.resolve();
      },
      reject: (provider: string, detail: string) => {
        calls.push(`reject ${provider}: ${detail}`);
      },
    };
    return { calls, logins };
  }

  it("brings the logins into the runner before the job and fetches renewals back afterwards", async () => {
    const { calls, logins } = withLogins();
    const exec = new FakeExec(scriptFor({}));
    const executor = new DockerJobExecutor({ exec, git: new FakeGit(scriptFor({})), config: CONFIG, logger: silentLogger(), agents: new FakeAgents(), logins });
    await executor.assign(assignment(), () => undefined);
    await executor.drain();
    expect(calls).toEqual([`prepare ${CONTAINER}`, `collect ${CONTAINER}`]);
  });

  it("reports a rejected login as \"waiting for sign-in\" and really re-runs the job on reassignment", async () => {
    const { calls, logins } = withLogins();
    const exec = new FakeExec(scriptFor({ claude: { lines: EXPIRED } }));
    const executor = new DockerJobExecutor({ exec, git: new FakeGit(scriptFor({})), config: CONFIG, logger: silentLogger(), agents: new FakeAgents(), logins });
    const sent: JobReportMessage[] = [];
    await executor.assign(assignment(), (message) => sent.push(message));
    await executor.drain();
    const result = resultOf(sent);
    expect(result.loginRequired).toEqual({ provider: "claude" });
    expect(result.error).toContain("no longer signed in");
    expect(calls).toContain("reject claude: Failed to authenticate: OAuth session expired and could not be refreshed");
    // Only the unfinished work is kept; nothing is committed for publishing.
    expect(exec.callsWith("commit").every((call) => call.argv.includes("--no-verify"))).toBe(true);

    const again: JobReportMessage[] = [];
    await executor.assign(assignment(), (message) => again.push(message));
    await executor.drain();
    expect(again[0]).toEqual({ type: "jobStatus", jobId: JOB_ID, status: "running" });
  });
});

describe("DockerJobExecutor: error cases", () => {
  it("fails if Claude ends with an error code, and then commits nothing", async () => {
    const { exec, sent } = await runJob({ claude: { exitCode: 1, stderr: "boom\nlast line" } });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("Claude exited with code 1");
    expect(result.error).toContain("last line");
    // Only the unfinished work is kept; nothing is committed for publishing.
    expect(exec.callsWith("commit").every((call) => call.argv.includes("--no-verify"))).toBe(true);
    expect(exec.callsWith("remove").length).toBe(1);
  });

  it("reports a reached usage limit with the keyword \"Usage limit\"", async () => {
    const lines = ['{"type":"result","subtype":"error","is_error":true,"result":"Claude AI usage limit reached|1767000000"}'];
    const { sent } = await runJob({ claude: { exitCode: 1, lines } });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("Usage limit");
    expect(outputTexts(sent).some((text) => text.includes("Usage limit"))).toBe(true);
  });

  it("reports the usage limit from rate_limit_event to the server with the reset time", async () => {
    const lines = [
      '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1767000000,"rateLimitType":"five_hour"}}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"You\'ve hit your limit · resets 3pm (UTC)"}]},"error":"rate_limit"}',
      '{"type":"result","subtype":"success","is_error":true,"result":"You\'ve hit your limit · resets 3pm (UTC)"}',
    ];
    const { exec, sent } = await runJob({ claude: { exitCode: 1, lines } });
    const result = resultOf(sent);
    expect(result.usageLimit).toEqual({ resetsAt: new Date(1767000000 * 1000).toISOString() });
    // Only the unfinished work is kept; nothing is committed for publishing.
    expect(exec.callsWith("commit").every((call) => call.argv.includes("--no-verify"))).toBe(true);
  });

  it("a rejected limit after which Claude continues successfully is not a usage limit", async () => {
    const lines = [
      '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1767000000,"rateLimitType":"seven_day_opus"}}',
      '{"type":"result","subtype":"success","is_error":false,"result":"Done."}',
    ];
    const { sent } = await runJob({ claude: { exitCode: 0, lines } });
    const result = resultOf(sent);
    expect(result.status).toBe("succeeded");
    expect(result.usageLimit).toBeUndefined();
  });

  it("reports a reached round limit as an error", async () => {
    const lines = ['{"type":"result","subtype":"error_max_turns","is_error":true,"result":""}'];
    const { sent } = await runJob({ claude: { exitCode: 0, lines } }, { limits: { timeoutMs: 60_000, maxTurns: 3 } });
    expect(resultOf(sent).error).toBe("The round limit of 3 rounds was reached.");
  });

  describe("round limit with a session", () => {
    const LIMIT_LINES = ['{"type":"system","subtype":"init","session_id":"s-limit"}', '{"type":"result","subtype":"error_max_turns","is_error":true,"result":""}'];
    const LIMITS = { limits: { timeoutMs: 60_000, maxTurns: 3 } };

    it("continues the same session once so that the work is published", async () => {
      const { exec, sent } = await runJob({ claudeSequence: [{ exitCode: 1, lines: LIMIT_LINES }] }, LIMITS);
      const runs = exec.callsWith("claude");
      expect(runs).toHaveLength(2);
      const second = runs[1]?.argv.join(" ") ?? "";
      expect(second).toContain("--resume");
      expect(second).toContain("s-limit");
      expect(second).toContain("Start nothing new");
      const result = resultOf(sent);
      expect(result.status).toBe("succeeded");
      expect(result.repositories[0]?.pushed).toBe(true);
    });

    it("fails when the continuation reaches the limit as well", async () => {
      const { exec, sent } = await runJob({ claude: { exitCode: 1, lines: LIMIT_LINES } }, LIMITS);
      expect(exec.callsWith("claude")).toHaveLength(2);
      expect(resultOf(sent).status).toBe("failed");
      expect(resultOf(sent).error).toBe("The round limit of 3 rounds was reached.");
    });
  });

  it("aborts with failed if a git step fails", async () => {
    const { exec, sent } = await runJob({ failFetch: true });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("Mirror update of \"app\" failed");
    expect(exec.calls.some((call) => call.argv.includes("claude"))).toBe(false);
    expect(exec.callsWith("remove").length).toBe(1);
  });

  it("rejects invalid input without doing anything in the container", async () => {
    const { exec, sent, executor } = setup({});
    await executor.assign(assignment({ branch: "--evil" }), (message) => sent.push(message));
    expect(sent).toEqual([{ type: "jobResult", jobId: JOB_ID, status: "failed", error: "Invalid branch name \"--evil\".", repositories: [] }]);
    expect(exec.calls).toHaveLength(0);
  });
});

describe("DockerJobExecutor: cancellation and time limit (FR-JOB-08/09)", () => {
  it("terminates Claude in the container on cancellation and reports cancelled", async () => {
    const env = setup({ claude: { hang: true } });
    await env.executor.assign(assignment(), env.send);
    await waitFor(() => env.exec.calls.some((call) => call.argv.includes("claude")));
    await env.executor.cancel({ type: "cancelJob", jobId: JOB_ID, runnerId: RUNNER_A });
    await env.executor.drain();
    const result = resultOf(env.sent);
    expect(result.status).toBe("cancelled");
    expect(result.error).toBeUndefined();
    expect(env.exec.callsWith("push")).toHaveLength(0);
    // The process in the container gets SIGTERM via the PID file.
    expect(env.exec.calls.some((call) => call.argv[0] === "sh" && call.argv.at(-1) === "TERM")).toBe(true);
  });

  it("terminates Claude in the container at the time limit and reports failed with the time limit reason", async () => {
    const env = setup({ claude: { hang: true } });
    // The server guarantees at least one minute; the test shortens the limit directly on the `number` type.
    await env.executor.assign(assignment({ limits: { timeoutMs: 50, maxTurns: 10 } }), env.send);
    await env.executor.drain();
    const result = resultOf(env.sent);
    expect(result.status).toBe("failed");
    expect(result.error).toBe("The job's time limit was exceeded.");
    expect(env.exec.calls.some((call) => call.argv[0] === "sh" && call.argv.at(-1) === "TERM")).toBe(true);
    expect(env.exec.callsWith("push")).toHaveLength(0);
  });
});

describe("DockerJobExecutor: runner removed", () => {
  it("ends the job without a result and keeps its worktree so that the work can be saved", async () => {
    const env = setup({ claude: { hang: true } });
    await env.executor.assign(assignment(), env.send);
    await waitFor(() => env.exec.calls.some((call) => call.argv.includes("claude")));
    await env.executor.abandon(RUNNER_A);
    expect(env.sent.some((message) => message.type === "jobResult")).toBe(false);
    expect(env.exec.calls.some((call) => call.argv.includes("worktree") && call.argv.includes("remove"))).toBe(false);
  });

  it("continues with the work saved from a removed runner", async () => {
    const { exec } = await runJob({ rescued: true });
    expect(exec.calls.find((call) => call.argv.includes("merge"))?.argv.at(-1)).toMatch(/^origin\/orca\/rescue\/[0-9a-f]{8}\/job-142$/);
  });
});

describe("DockerJobExecutor: interrupted runs", () => {
  const limit: Script = { exitCode: 1, lines: [JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached|1900000000" })] };

  it("commits and pushes the unfinished work before the worktree is removed", async () => {
    const env = await runJob({ claude: limit });
    expect(resultOf(env.sent).usageLimit).toBeDefined();
    const calls = env.exec.calls.map((call) => call.argv);
    const committed = calls.findIndex((argv) => argv.includes("--no-verify"));
    const removed = calls.findIndex((argv) => argv.includes("worktree") && argv.includes("remove"));
    expect(committed).toBeGreaterThan(-1);
    expect(removed).toBeGreaterThan(committed);
    expect(env.git.callsOf("push")[0]?.argv.at(-1)).toMatch(/^orca\/rescue\/[0-9a-f]{8}\/job-142$/);
  });

  it("runs again when the job is assigned again after the usage limit", async () => {
    const env = await runJob({ claude: limit });
    await env.executor.assign(assignment(), env.send);
    await env.executor.drain();
    expect(env.exec.calls.filter((call) => call.argv.includes("claude"))).toHaveLength(2);
  });

  it("continues with the work of the earlier run", async () => {
    const { exec } = await runJob({ wip: true });
    expect(exec.calls.some((call) => call.argv.includes("merge") && call.argv.includes("refs/orca/wip/job-142"))).toBe(true);
  });
});

describe("DockerJobExecutor: repeated assignment", () => {
  it("does not run an already finished job again, but resends its result", async () => {
    const env = await runJob({});
    const claudeRuns = env.exec.calls.filter((call) => call.argv.includes("claude")).length;
    const later: JobReportMessage[] = [];
    await env.executor.assign(assignment(), (message) => later.push(message));
    expect(later).toEqual([resultOf(env.sent)]);
    expect(env.exec.calls.filter((call) => call.argv.includes("claude")).length).toBe(claudeRuns);
  });
});

/** Waits until `condition` holds (short polling for running background tasks). */
async function waitFor(condition: () => boolean): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 3000) {
      throw new Error("Timeout in test");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("Tool channel in the job", () => {
  it("opens the channel before the run, starts Claude with the MCP configuration and closes the channel afterwards", async () => {
    const { exec, agents, sent } = await runJob({});
    expect(agents.opened).toEqual([{ jobId: JOB_ID, runnerId: RUNNER_A }]);
    expect(agents.closed).toEqual([JOB_ID]);
    const claude = exec.calls.find((call) => call.argv.includes("claude"));
    expect(claude?.argv).toContain("--mcp-config");
    expect(claude?.argv[claude.argv.indexOf("--mcp-config") + 1]).toBe("/orca/jobs/fake/mcp.json");
    expect(claude?.env).toEqual({ MCP_TOOL_TIMEOUT: String(24 * 60 * 60 * 1000), CLAUDE_CODE_MCP_STARTUP_WAIT_MS: "30000" });
    expect(resultOf(sent).status).toBe("succeeded");
  });

  it("reports an error if the channel cannot be opened, and does not start Claude", async () => {
    const env = setup({});
    const broken = new DockerJobExecutor({
      exec: env.exec,
      git: env.git,
      config: CONFIG,
      logger: silentLogger(),
      agents: {
        open: () => Promise.reject(new Error("Socket busy")),
        close: () => Promise.resolve(),
      },
    });
    await broken.assign(assignment(), env.send);
    await broken.drain();
    expect(resultOf(env.sent)).toMatchObject({ status: "failed", error: "Socket busy" });
    expect(env.exec.calls.some((call) => call.argv.includes("claude"))).toBe(false);
  });
});

describe("dockerExecArgs", () => {
  it("builds docker exec without a shell and with the working directory as its own argument", () => {
    expect(dockerExecArgs("orca-runner-x", ["git", "status"], "/work/job-1/app")).toEqual([
      "exec",
      "--workdir",
      "/work/job-1/app",
      "orca-runner-x",
      "git",
      "status",
    ]);
    expect(dockerExecArgs("orca-runner-x", ["true"], undefined)).toEqual(["exec", "orca-runner-x", "true"]);
  });
});

describe("DockerJobExecutor: permission modes and CLI selection (step 7a)", () => {
  const READ_ONLY: AgentPermissions = { mode: "read_only", allowedCommands: [] };

  it("read_only: starts Claude with read tools only, does not commit or push", async () => {
    const { exec, sent } = await runJob({}, { permissions: READ_ONLY });
    const launch = exec.calls.find((call) => call.argv.includes("claude"));
    expect(launch?.argv).toContain("dontAsk");
    expect(launch?.argv).not.toContain("acceptEdits");
    expect(exec.callsWith("commit")).toHaveLength(0);
    expect(exec.callsWith("push")).toHaveLength(0);
    const result = resultOf(sent);
    expect(result.status).toBe("succeeded");
    expect(result.repositories[0]?.pushed).toBe(false);
    expect(result.repositories[0]?.commitCount).toBe(0);
  });

  it("edit with changes commits and pushes as before", async () => {
    const { exec, sent } = await runJob({}, { permissions: { mode: "edit", allowedCommands: [] } });
    expect(exec.callsWith("commit").length).toBeGreaterThan(0);
    expect(resultOf(sent).status).toBe("succeeded");
  });

  it("starts the codex CLI in the worktree with the capability codex and commits as with Claude", async () => {
    const { exec, sent } = await runJob({}, { capability: "codex", permissions: { mode: "edit", allowedCommands: [] } });
    const launch = exec.calls.find((call) => call.argv.includes("codex"));
    expect(launch?.cwd).toBe("/work/job-142/app");
    expect(launch?.argv).not.toContain("claude");
    expect(launch?.argv).toContain("workspace-write");
    expect(exec.calls.some((call) => call.argv.includes("claude"))).toBe(false);
    expect(outputTexts(sent)).toContain("The file is changed.");
    expect(resultOf(sent).summary).toBe("The file is changed.");
    expect(exec.callsWith("commit").length).toBeGreaterThan(0);
    expect(resultOf(sent).status).toBe("succeeded");
  });

  it("codex with read_only never commits", async () => {
    const { exec, sent } = await runJob({}, { capability: "codex", permissions: READ_ONLY });
    expect(exec.callsWith("codex")).not.toHaveLength(0);
    expect(exec.callsWith("commit")).toHaveLength(0);
    expect(resultOf(sent).status).toBe("succeeded");
  });

  it("fails if there is no CLI for the capability, and creates nothing", async () => {
    const { exec, sent, agents } = await runJob({}, { capability: "gpu" });
    expect(resultOf(sent).status).toBe("failed");
    expect(resultOf(sent).error).toContain("no CLI for the capability \"gpu\"");
    expect(agents.opened).toHaveLength(0);
    expect(exec.calls.some((call) => call.argv.includes("claude") || call.argv.includes("codex"))).toBe(false);
  });

  it("codex with edit_and_run is rejected before the start", async () => {
    const { exec, sent } = await runJob({}, { capability: "codex", permissions: { mode: "edit_and_run", allowedCommands: ["pnpm test"] } });
    expect(resultOf(sent).status).toBe("failed");
    expect(resultOf(sent).error).toContain("not supported");
    expect(exec.calls.some((call) => call.argv.includes("codex"))).toBe(false);
  });

  it("aborts Codex when the round limit is exceeded, because the CLI does not enforce it itself", async () => {
    const lines = [
      '{"type":"turn.started"}',
      '{"type":"turn.started"}',
      '{"type":"turn.started"}',
      '{"type":"turn.completed"}',
    ];
    const { sent } = await runJob({ codex: { lines } }, { capability: "codex", limits: { timeoutMs: 60_000, maxTurns: 2 } });
    expect(resultOf(sent).status).toBe("failed");
    expect(resultOf(sent).error).toBe("The round limit of 2 rounds was reached.");
  });

  it("reports a Codex error with the reason from turn.failed", async () => {
    const lines = ['{"type":"turn.failed","error":{"message":"Model gone"}}'];
    const { sent } = await runJob({ codex: { exitCode: 1, lines } }, { capability: "codex" });
    expect(resultOf(sent).error).toBe("Codex reported an error: Model gone");
  });

  it("reports a Codex usage limit with the keyword \"Usage limit\"", async () => {
    const lines = ['{"type":"turn.failed","error":{"message":"You\'ve hit your usage limit."}}'];
    const { sent } = await runJob({ codex: { exitCode: 1, lines } }, { capability: "codex" });
    expect(resultOf(sent).error).toContain("Usage limit");
  });

  it("full starts Claude with --dangerously-skip-permissions", async () => {
    const { exec } = await runJob({}, { permissions: { mode: "full", allowedCommands: [] } });
    const launch = exec.calls.find((call) => call.argv.includes("claude"));
    expect(launch?.argv).toContain("--dangerously-skip-permissions");
  });

  it("edit_and_run passes the approved commands as Bash rules", async () => {
    const { exec } = await runJob({}, { permissions: { mode: "edit_and_run", allowedCommands: ["pnpm test"] } });
    const launch = exec.calls.find((call) => call.argv.includes("claude"));
    expect(launch?.argv).toContain("Bash(pnpm test:*)");
  });
});

describe("DockerJobExecutor: branches of predecessor jobs", () => {
  it("merges existing predecessor branches after creating the worktree and skips missing ones", async () => {
    const { exec, sent } = await runJob({ missingRemote: ["orca/job-8"] }, { baseBranches: ["orca/job-7", "orca/job-8"] });
    const merges = exec.callsWith("merge").map((call) => call.argv);
    expect(merges).toEqual([["git", "-C", "/work/job-142/app", "merge", "--no-edit", "origin/orca/job-7"]]);
    const order = exec.calls.map((call) => call.argv.join(" "));
    expect(order.findIndex((line) => line.includes("worktree add"))).toBeLessThan(order.findIndex((line) => line.includes(" merge ")));
    expect(resultOf(sent).status).toBe("succeeded");
    expect(outputTexts(sent).join("\n")).not.toContain("conflict");
  });

  it("aborts the merge on a conflict and lets the job fail with a clear message", async () => {
    const { exec, sent } = await runJob({ mergeConflict: true }, { baseBranches: ["orca/job-7"] });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("\"orca/job-7\"");
    expect(result.error).toContain("\"app\"");
    expect(exec.callsWith("merge").some((call) => call.argv.includes("--abort"))).toBe(true);
    expect(exec.calls.some((call) => call.argv.includes("claude"))).toBe(false);
  });

  it("merges nothing for a conflict job on an existing branch", async () => {
    const { exec } = await runJob({}, { existingBranch: true, baseBranches: ["orca/job-7"] });
    expect(exec.callsWith("merge")).toEqual([]);
  });
});

describe("DockerJobExecutor: continue an existing branch (plan, follow-up task, conflict job)", () => {
  const PR = "https://github.com/owner/app/pull/7";

  it("continues a published branch and uses its open PR instead of creating a new one", async () => {
    const { exec, sent } = await runJob({ ghAuthExit: 0, branchPublished: true, openPrs: JSON.stringify([{ url: PR }]) }, { existingBranch: true });
    const worktree = exec.calls.find((call) => call.argv.includes("worktree") && call.argv.includes("add"));
    expect(worktree?.argv).toEqual(["git", "-C", "/project/app", "worktree", "add", "-B", "orca/job-142", "/work/job-142/app", "origin/orca/job-142"]);
    expect(exec.calls.some((call) => call.argv[1] === "pr" && call.argv[2] === "create")).toBe(false);
    expect(resultOf(sent).repositories[0]?.pullRequestUrl).toBe(PR);
  });

  it("fails if the branch of a conflict job is missing on the remote", async () => {
    const { sent } = await runJob({}, { existingBranch: true });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("The branch \"orca/job-142\" is missing");
  });

  it("plan: works locally on orca/job-<n>, starts from the shared branch and pushes there, without merging it with itself", async () => {
    const { exec, git, sent } = await runJob({ ghAuthExit: 0, openPrs: JSON.stringify([{ url: PR }]) }, { branch: "orca/plan-3", baseBranches: ["orca/plan-3"] });
    const worktree = exec.calls.find((call) => call.argv.includes("worktree") && call.argv.includes("add"));
    expect(worktree?.argv).toEqual(["git", "-C", "/project/app", "worktree", "add", "-B", "orca/job-142", "/work/job-142/app", "origin/orca/plan-3"]);
    expect(exec.calls.filter((call) => call.argv.includes("merge"))).toHaveLength(0);
    expect(git.callsOf("push")[0]?.argv).toEqual(["push", "142", "app", "https://github.com/owner/app.git", "orca/plan-3"]);
    expect(resultOf(sent).repositories[0]).toEqual({ alias: "app", branch: "orca/plan-3", pushed: true, commitCount: 1, pullRequestUrl: PR });
    // The prompt names the local branch and the published one.
    const launch = exec.calls.find((call) => call.argv.includes("claude"));
    expect(launch?.argv.join(" ")).toContain("\"orca/plan-3\"");
  });

  it("counts only own commits: without changes nothing is pushed and no PR is opened (pure check)", async () => {
    const { exec, git, sent } = await runJob({ ghAuthExit: 0, dirty: false, ahead: "0" }, { branch: "orca/plan-3", baseBranches: ["orca/plan-3"] });
    const ahead = exec.callsWith("rev-list")[0];
    expect(ahead?.argv.at(-1)).toBe(`${START}..HEAD`);
    expect(git.callsOf("push")).toHaveLength(0);
    expect(git.calls.some((call) => call.argv[0] === "gh" && call.argv[1] === "pr")).toBe(false);
    const result = resultOf(sent);
    expect(result.status).toBe("succeeded");
    expect(result.repositories[0]).toEqual({ alias: "app", branch: "orca/plan-3", pushed: false, commitCount: 0 });
  });

  it("merges the newer state of a parallel job on a rejected push and pushes again", async () => {
    const rejected = { exitCode: 1, stderr: " ! [rejected]        HEAD -> orca/plan-3 (fetch first)\nerror: failed to push some refs" };
    const { exec, git, sent } = await runJob({ pushSequence: [rejected] }, { branch: "orca/plan-3" });
    expect(git.callsOf("push")).toHaveLength(2);
    // Before the second push the mirror in the sidecar is updated, then the agent fetches from it.
    expect(git.callsOf("mirror-sync")).toHaveLength(2);
    expect(exec.calls.some((call) => call.argv.includes("refs/heads/orca/plan-3:refs/remotes/origin/orca/plan-3"))).toBe(true);
    expect(exec.calls.find((call) => call.argv.includes("merge"))?.argv).toEqual(["git", "-C", "/work/job-142/app", "merge", "--no-edit", "origin/orca/plan-3"]);
    expect(resultOf(sent).repositories[0]).toMatchObject({ pushed: true, branch: "orca/plan-3" });
  });

  it("reports a conflict with the parallel job as a push error", async () => {
    const rejected = { exitCode: 1, stderr: " ! [rejected]        HEAD -> orca/plan-3 (fetch first)" };
    const { exec, git, sent } = await runJob({ pushSequence: [rejected], mergeConflict: true }, { branch: "orca/plan-3" });
    // The job branch once, then the unfinished work to the rescue branch.
    expect(git.callsOf("push").map((call) => call.argv.at(-1)?.startsWith("orca/rescue/"))).toEqual([false, true]);
    expect(exec.calls.some((call) => call.argv.includes("--abort"))).toBe(true);
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.repositories[0]?.error).toContain("without a conflict");
  });
});

describe("DockerJobExecutor: network allowlist", () => {
  function withEgress(denied: readonly { host: string; count: number; allowable: boolean }[], proxyUrl: string | null = "http://orca-proxy-x:3128") {
    const queries: Date[] = [];
    const egress: EgressView = {
      proxyUrlOf: () => proxyUrl ?? undefined,
      mark: () => Promise.resolve(proxyUrl === null ? undefined : new Date("2026-01-01T00:00:00Z")),
      deniedSince: (_runnerId, since) => {
        queries.push(since);
        return Promise.resolve(denied);
      },
    };
    const exec = new FakeExec(scriptFor({}));
    const executor = new DockerJobExecutor({ exec, git: new FakeGit(scriptFor({})), config: CONFIG, logger: silentLogger(), agents: new FakeAgents(), egress });
    const sent: JobReportMessage[] = [];
    return { exec, executor, sent, queries, send: (message: JobReportMessage) => sent.push(message) };
  }

  it("appends a note about blocked hosts to the output at the end of the job", async () => {
    const env = withEgress([{ host: "example.com", count: 3, allowable: true }]);
    await env.executor.assign(assignment(), env.send);
    await env.executor.drain();
    expect(outputTexts(env.sent)).toContain("Network: blocked: example.com (3×) — approve in the \"Network\" plugin");
    expect(env.queries).toEqual([new Date("2026-01-01T00:00:00Z")]);
  });

  it("writes nothing if nothing was blocked, and does not ask without a proxy", async () => {
    const quiet = withEgress([]);
    await quiet.executor.assign(assignment(), quiet.send);
    await quiet.executor.drain();
    expect(outputTexts(quiet.sent)).not.toContain("Network:");
    const open = withEgress([{ host: "x.example.com", count: 1, allowable: true }], null);
    await open.executor.assign(assignment(), open.send);
    await open.executor.drain();
    expect(open.queries).toEqual([]);
  });

  it("starts Claude with the proxy for the browser", async () => {
    const env = withEgress([]);
    await env.executor.assign(assignment(), env.send);
    await env.executor.drain();
    const claude = env.exec.callsWith("claude")[0];
    expect(claude?.argv.join("\n")).toContain("--proxy-server");
    expect(claude?.argv.join("\n")).toContain("http://orca-proxy-x:3128");
  });
});

describe("DockerJobExecutor: question still open when the agent ends", () => {
  const cliRuns = (exec: FakeExec, name: string) => exec.calls.filter((call) => call.argv.includes(name));

  it.each(["claude", "codex"] as const)("continues %s with the answer in the same session before it publishes", async (capability) => {
    const env = setup();
    env.agents.lateAnswers.push("Verdicts from Eme:\nImage 1: rejected");
    await env.executor.assign(assignment({ capability }), env.send);
    await env.executor.drain();
    const runs = cliRuns(env.exec, capability);
    expect(runs).toHaveLength(2);
    const second = runs[1]?.argv.join(" ") ?? "";
    expect(second).toContain("Image 1: rejected");
    expect(second).toContain("resume");
    expect(resultOf(env.sent).status).toBe("succeeded");
  });

  it("does not finish while the answer is missing, and can be cancelled", async () => {
    const env = setup();
    env.agents.lateAnswers.push("never");
    await env.executor.assign(assignment(), env.send);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(env.sent.some((message) => message.type === "jobResult")).toBe(false);
    await env.executor.cancel({ type: "cancelJob", jobId: JOB_ID, runnerId: RUNNER_A });
    await env.executor.drain();
    expect(resultOf(env.sent).status).toBe("cancelled");
    expect(cliRuns(env.exec, "claude")).toHaveLength(1);
  });
});

describe("DockerJobExecutor: verify loop", () => {
  const VERIFY = { maxRepairRounds: 2, failIfRed: false, timeoutSec: 60 };
  const harness = (command: string | null, extra: Partial<typeof VERIFY> = {}) => ({
    harness: { scratchpad: true, board: true, browser: true, mcpServers: [], env: [], verify: { command, ...VERIFY, ...extra } },
  });
  const claudeRuns = (exec: FakeExec): number => exec.calls.filter((call) => call.argv.includes("claude")).length;

  it("detects the checks from package.json and reports them green", async () => {
    const probe = 'file:package.json\nfile:pnpm-lock.yaml\ntool:corepack\ntool:npm\n---package.json---\n{"scripts":{"test":"vitest run","lint":"eslint ."}}';
    const { exec, sent } = await runJob({ probe }, harness(null));
    const result = resultOf(sent);
    expect(result.status).toBe("succeeded");
    expect(result.verify).toEqual({ ok: true, repairRounds: 0, output: "", command: "corepack pnpm install --frozen-lockfile && corepack pnpm run lint && corepack pnpm run test" });
    expect(result.summary).toContain("are green");
    expect(claudeRuns(exec)).toBe(1);
  });

  it("lets the agent repair red checks and reports green after one round", async () => {
    const { exec, sent } = await runJob({ verifySequence: [{ exitCode: 1, stdout: "1 test failed" }] }, harness("pnpm test"));
    const result = resultOf(sent);
    expect(result.verify).toEqual({ ok: true, repairRounds: 1, output: "", command: "pnpm test" });
    expect(claudeRuns(exec)).toBe(2);
    const repair = exec.calls.filter((call) => call.argv.includes("claude"))[1];
    expect(repair?.argv.join(" ")).toContain("1 test failed");
  });

  it("stops after the maximum of repair rounds and fails only with failIfRed", async () => {
    const red = { exitCode: 1, stdout: "still red" };
    const published = await runJob({ verifySequence: [red, red, red] }, harness("pnpm test"));
    expect(resultOf(published.sent).status).toBe("succeeded");
    expect(resultOf(published.sent).verify).toMatchObject({ ok: false, repairRounds: 2, command: "pnpm test" });
    expect(claudeRuns(published.exec)).toBe(3);

    const strict = await runJob({ verifySequence: [red, red, red] }, harness("pnpm test", { failIfRed: true }));
    const result = resultOf(strict.sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("stayed red");
  });

  it("checks nothing if no checks are detected", async () => {
    const { sent } = await runJob({ probe: "file:README.md\n" }, harness(null));
    const result = resultOf(sent);
    expect(result.status).toBe("succeeded");
    expect(result.verify).toBeUndefined();
  });
});
