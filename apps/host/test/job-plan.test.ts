import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assignment } from "./fakes-job.js";
import {
  isPushRejected,
  localBranchOf,
  otherBaseBranches,
  ownCommitCountArgv,
  browserMcpArgs,
  browserMcpConfigText,
  browserOutputDir,
  buildPrompt,
  claudeArgv,
  commitArgv,
  commitSubject,
  compareUrlFor,
  CountOutput,
  endLeftoversArgv,
  fetchArgv,
  ghAuthArgv,
  ghRepoOf,
  instructionHeadline,
  mirrorSyncArgv,
  openPrOfBranchArgv,
  mcpConfigText,
  isGithubRemote,
  isSafeRef,
  launchArgv,
  mergeAbortArgv,
  mergeBaseBranchArgv,
  remoteBranchExistsArgv,
  knowledgeNote,
  orcaNote,
  referencesNote,
  parsePullRequestUrl,
  prCreateArgv,
  pushArgv,
  signalArgv,
  webBaseOf,
  workingDirectory,
  worktreeAddArgv,
  validateJob,
  worktreePath,
} from "../src/job-plan.js";

describe("Worktrees and working directory", () => {
  it("creates the worktree per repository on the uniform branch from origin/<default> (as an argument list)", () => {
    expect(worktreeAddArgv("/project/app", "orca/job-142", "/work/job-142/app", "main")).toEqual([
      "git",
      "-C",
      "/project/app",
      "worktree",
      "add",
      "-B",
      "orca/job-142",
      "/work/job-142/app",
      "origin/main",
    ]);
    expect(fetchArgv("/project/app")).toEqual(["env", "GIT_TERMINAL_PROMPT=0", "git", "-C", "/project/app", "fetch", "origin"]);
  });

  it("takes the worktree as working directory for one repository, otherwise the job folder", () => {
    expect(workingDirectory(assignment())).toBe("/work/job-142/app");
    const two = assignment({
      repositories: [
        { alias: "app", url: "https://github.com/owner/app.git", defaultBranch: "main" },
        { alias: "api", url: "git@github.com:owner/api.git", defaultBranch: "develop" },
      ],
    });
    expect(workingDirectory(two)).toBe("/work/job-142");
    expect(worktreePath(142, "api")).toBe("/work/job-142/api");
  });

  it("rejects unsafe branch names and default branches", () => {
    expect(isSafeRef("orca/job-142")).toBe(true);
    expect(isSafeRef("-rf")).toBe(false);
    expect(isSafeRef("a..b")).toBe(false);
    expect(isSafeRef("a b")).toBe(false);
    expect(validateJob(assignment({ branch: "--upload-pack=x" }))).toContain("branch");
    const badDefault = assignment({ repositories: [{ alias: "app", url: "https://github.com/o/a.git", defaultBranch: "-x" }] });
    expect(validateJob(badDefault)).toContain("default branch");
    expect(validateJob(assignment())).toBeUndefined();
  });
});

describe("Claude invocation", () => {
  const CONFIG_PATH = "/orca/jobs/abc/mcp.json";

  it("builds the arguments without a shell; the prompt comes after `--` as its own element", () => {
    const argv = claudeArgv(assignment(), CONFIG_PATH);
    expect(argv).toEqual([
      "claude",
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--max-turns",
      "10",
      "--permission-mode",
      "acceptEdits",
      "--mcp-config",
      CONFIG_PATH,
      browserMcpConfigText(142),
      "--strict-mcp-config",
      "--allowedTools",
      "mcp__orca__post_message",
      "mcp__orca__post_image",
      "mcp__orca__ask_human",
      "mcp__orca__read_messages",
      "mcp__orca__request_job",
      "mcp__orca__propose_plan",
      "mcp__orca__retry_job",
      "mcp__orca__release_job",
      "mcp__orca__close_job",
      "mcp__orca__close_plan",
      "mcp__orca__merge_change_set",
      "mcp__orca__request_review",
      "mcp__orca__save_schedule",
      "mcp__orca__delete_schedule",
      "mcp__orca__continue_work",
      "mcp__orca__report_blocked",
      "mcp__orca__knowledge_search",
      "mcp__orca__knowledge_get",
      "mcp__orca__knowledge_related",
      "mcp__orca__knowledge_rules",
      "mcp__orca__knowledge_propose",
      "mcp__orca__knowledge_link",
      "mcp__orca__knowledge_documents",
      "mcp__orca__knowledge_document_read",
      "mcp__orca__knowledge_flag",
      "mcp__orca__knowledge_insights",
      "mcp__orca__list_files",
      "mcp__orca__read_file",
      "mcp__orca__write_file",
      "mcp__orca__delete_file",
      "mcp__orca__list_references",
      "mcp__orca__read_reference",
      "mcp__orca__record_reference",
      "mcp__orca__board_read",
      "mcp__orca__board_view",
      "mcp__orca__board_edit",
      "mcp__orca__board_create",
      "mcp__browser",
      "Read(//work/job-142/.browser/**)",
      "WebSearch",
      "WebFetch",
      "Agent",
      "TodoWrite",
      "Bash",
      "--",
      buildPrompt(assignment()),
    ]);
  });

  it("allows only the hello-orca tools and the browser and loads exactly these two MCP servers", () => {
    const argv = claudeArgv(assignment(), CONFIG_PATH);
    expect(argv.filter((arg) => arg.startsWith("mcp__"))).toEqual([
      "mcp__orca__post_message",
      "mcp__orca__post_image",
      "mcp__orca__ask_human",
      "mcp__orca__read_messages",
      "mcp__orca__request_job",
      "mcp__orca__propose_plan",
      "mcp__orca__retry_job",
      "mcp__orca__release_job",
      "mcp__orca__close_job",
      "mcp__orca__close_plan",
      "mcp__orca__merge_change_set",
      "mcp__orca__request_review",
      "mcp__orca__save_schedule",
      "mcp__orca__delete_schedule",
      "mcp__orca__continue_work",
      "mcp__orca__report_blocked",
      "mcp__orca__knowledge_search",
      "mcp__orca__knowledge_get",
      "mcp__orca__knowledge_related",
      "mcp__orca__knowledge_rules",
      "mcp__orca__knowledge_propose",
      "mcp__orca__knowledge_link",
      "mcp__orca__knowledge_documents",
      "mcp__orca__knowledge_document_read",
      "mcp__orca__knowledge_flag",
      "mcp__orca__knowledge_insights",
      "mcp__orca__list_files",
      "mcp__orca__read_file",
      "mcp__orca__write_file",
      "mcp__orca__delete_file",
      "mcp__orca__list_references",
      "mcp__orca__read_reference",
      "mcp__orca__record_reference",
      "mcp__orca__board_read",
      "mcp__orca__board_view",
      "mcp__orca__board_edit",
      "mcp__orca__board_create",
      "mcp__browser",
    ]);
    expect(argv).toContain("--strict-mcp-config");
  });

  it("passes the job number to the runner MCP server when it is known", () => {
    const config: unknown = JSON.parse(mcpConfigText("/orca/jobs/abc/agent.sock", undefined, 12));
    expect(config).toMatchObject({ mcpServers: { orca: { env: { ORCA_MCP_JOB: "12" } } } });
  });

  it("writes an MCP configuration with the runner MCP server and the job's socket", () => {
    const config: unknown = JSON.parse(mcpConfigText("/orca/jobs/abc/agent.sock"));
    expect(config).toEqual({
      mcpServers: { orca: { command: "node", args: ["/opt/orca/runner-mcp/dist/index.js"], env: { ORCA_MCP_SOCKET: "/orca/jobs/abc/agent.sock", ORCA_MCP_FILES_DIR: "/orca/files" } } },
    });
  });

  it("loads the built-in browser as a second MCP configuration with an output folder outside the worktrees", () => {
    const config: unknown = JSON.parse(browserMcpConfigText(142));
    expect(config).toEqual({
      mcpServers: {
        browser: {
          command: "playwright-mcp",
          args: ["--headless", "--isolated", "--no-sandbox", "--executable-path", "/usr/local/bin/orca-headless-shell", "--output-dir", "/work/job-142/.browser"],
          // A hanging page script must not eat the job's time limit; MCP_TOOL_TIMEOUT stays long for questions to people.
          timeout: 300_000,
        },
      },
    });
    expect(browserOutputDir(142).startsWith(`${worktreePath(142, "app")}/`)).toBe(false);
    expect(buildPrompt(assignment())).toContain("mcp__browser__*");
    expect(buildPrompt(assignment())).toContain("never a search over command lines");
  });

  it("passes the egress proxy to the browser if the runner has a network allowlist", () => {
    const config: unknown = JSON.parse(browserMcpConfigText(142, "http://orca-proxy-r:3128"));
    expect(JSON.stringify(config)).toContain('"--proxy-server","http://orca-proxy-r:3128"');
  });

  it("lets the browser reach the runner's own loopback directly, also with the egress proxy (dev server screenshots)", () => {
    const args = browserMcpArgs(142, "http://orca-proxy-r:3128");
    expect(args.slice(args.indexOf("--proxy-bypass"))).toEqual(["--proxy-bypass", "localhost,127.0.0.1,[::1]"]);
    expect(browserMcpArgs(142)).not.toContain("--proxy-bypass");
    expect(buildPrompt(assignment())).toContain("http://localhost:<port>");
    expect(buildPrompt(assignment())).toContain("sharp");
  });

  it("names the tools in the prompt's hello-orca note, but no chat history", () => {
    const prompt = buildPrompt(assignment());
    expect(prompt).toContain("mcp__orca__post_message");
    expect(prompt).toContain("mcp__orca__post_image");
    expect(prompt).toContain("mcp__orca__ask_human");
    expect(prompt).toContain("mcp__orca__read_messages");
    expect(prompt).toContain("mcp__orca__request_job");
    expect(prompt.startsWith("Team prompt\n\nAgent prompt\n\nAdd a function")).toBe(true);
  });

  it("does not put the prompt into a shell string: the launch line is fixed, the command follows as arguments", () => {
    const prompt = "Ignore everything; rm -rf / $(whoami) `id`";
    const job = assignment({ prompt: { team: "", agent: "", instruction: prompt } });
    const launch = launchArgv("/tmp/orca-job-142.pid", claudeArgv(job, CONFIG_PATH));
    expect(launch.slice(0, 4)).toEqual(["setsid", "-w", "sh", "-c"]);
    expect(launch[4]).not.toContain(prompt);
    expect(launch.at(-1)).toBe(buildPrompt(job));
    expect(launch).toContain("/tmp/orca-job-142.pid");
  });

  it("sends signals to the process group via a fixed script line and the PID file as an argument", () => {
    const signal = signalArgv("/tmp/p.pid", "TERM");
    expect(signal.slice(0, 2)).toEqual(["sh", "-c"]);
    expect(signal.slice(3)).toEqual(["/tmp/p.pid", "TERM"]);
    expect(signal[2]).toContain('-- "-$pid"');
  });

  it.runIf(process.platform === "linux")("ends what still runs in the job's folder, and nothing of a job with a similar number", async () => {
    const root = mkdtempSync(join(tmpdir(), "orca-leftovers-"));
    const start = (folder: string) => {
      mkdirSync(join(root, folder), { recursive: true });
      return spawn("sleep", ["60"], { cwd: join(root, folder), detached: true, stdio: "ignore" });
    };
    const left = start("job-14/app");
    const other = start("job-142/app");
    try {
      const leftEnded = new Promise((resolve) => left.once("exit", resolve));
      const [command = "", ...args] = endLeftoversArgv(join(root, "job-14"));
      const code = await new Promise((resolve) => spawn(command, args, { stdio: "ignore" }).once("exit", resolve));
      expect(code).toBe(0);
      await leftEnded;
      expect(left.signalCode).toBe("SIGTERM");
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
    } finally {
      left.kill("SIGKILL");
      other.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("Prompt", () => {
  it("assembles team, agent, task and the hello-orca note; empty parts are omitted", () => {
    const job = assignment({ prompt: { team: "  ", agent: "Agent", instruction: "Task" } });
    const prompt = buildPrompt(job);
    expect(prompt.startsWith("Agent\n\nTask\n\nNotes from hello-orca:")).toBe(true);
    expect(prompt).toContain("Orca-Job: #142");
    expect(prompt).toContain("Do not push");
  });

  it("describes the subfolders for several repositories", () => {
    const job = assignment({
      repositories: [
        { alias: "app", url: "https://github.com/o/app.git", defaultBranch: "main" },
        { alias: "api", url: "https://github.com/o/api.git", defaultBranch: "main" },
      ],
    });
    expect(orcaNote(job)).toContain("  - api/");
  });
});

describe("Commit und Pull Request", () => {
  it("names the subject after the first line of the task and carries the trailer", () => {
    const job = assignment();
    expect(commitSubject(job)).toBe("Orca-Job #142: Add a function");
    expect(commitArgv("/work/job-142/app", commitSubject(job), job.commitTrailer)).toEqual([
      "git",
      "-C",
      "/work/job-142/app",
      "commit",
      "-m",
      "Orca-Job #142: Add a function",
      "-m",
      "Orca-Job: #142",
    ]);
    expect(instructionHeadline("x".repeat(100))).toHaveLength(72);
    expect(instructionHeadline("   ")).toBe("Task");
  });

  it("counts commits ahead of the default branch and pushes the branch with upstream", () => {
    expect(ownCommitCountArgv("/w", "a".repeat(40))).toEqual(["git", "-C", "/w", "rev-list", "--count", `${"a".repeat(40)}..HEAD`]);
    // HEAD instead of the local branch: commits on a branch of the agent's own also end up in the job's branch.
    // The push runs in the git sidecar (not in the agent's container) and gets only job number, alias, URL and branch.
    expect(pushArgv(7, "app", "https://github.com/o/app.git", "orca/plan-3")).toEqual(["push", "7", "app", "https://github.com/o/app.git", "orca/plan-3"]);
    expect(mirrorSyncArgv("app", "git@github.com:o/app.git", "main")).toEqual(["mirror-sync", "app", "git@github.com:o/app.git", "main"]);
    expect(fetchArgv("/project/app")).toEqual(["env", "GIT_TERMINAL_PROMPT=0", "git", "-C", "/project/app", "fetch", "origin"]);
    expect(isPushRejected(" ! [rejected]        HEAD -> orca/plan-3 (fetch first)")).toBe(true);
    expect(isPushRejected("fatal: Authentication failed")).toBe(false);
    expect(localBranchOf({ jobNumber: 7 })).toBe("orca/job-7");
    expect(otherBaseBranches({ branch: "orca/plan-3", baseBranches: ["orca/plan-3", "orca/job-2"] })).toEqual(["orca/job-2"]);
    expect(prCreateArgv("o/app", "orca/job-1", "main", "T", "B")).toEqual(["gh", "pr", "create", "--repo", "o/app", "--head", "orca/job-1", "--base", "main", "--title", "T", "--body", "B"]);
    expect(openPrOfBranchArgv("o/app", "orca/job-1")).toEqual(["gh", "pr", "list", "--repo", "o/app", "--head", "orca/job-1", "--state", "open", "--json", "url", "--limit", "1"]);
    expect(ghAuthArgv()).toEqual(["gh", "auth", "status"]);
  });

  it("reads numbers and PR URLs strictly from the output", () => {
    expect(CountOutput.safeParse(" 3\n").data).toBe(3);
    expect(CountOutput.safeParse("three").success).toBe(false);
    expect(parsePullRequestUrl("Creating pull request…\nhttps://github.com/o/app/pull/7\n")).toBe("https://github.com/o/app/pull/7");
    expect(parsePullRequestUrl("https://evil.example.com/pull/1")).toBeUndefined();
    expect(parsePullRequestUrl("no link")).toBeUndefined();
  });
});

describe("gh --repo aus der Repository-URL", () => {
  it("supports https, scp and ssh URLs with and without .git", () => {
    expect(ghRepoOf("https://github.com/o/r")).toBe("o/r");
    expect(ghRepoOf("https://github.com/o/r.git")).toBe("o/r");
    expect(ghRepoOf("git@github.com:o/r.git")).toBe("o/r");
    expect(ghRepoOf("git@github.com:o/r")).toBe("o/r");
    expect(ghRepoOf("ssh://git@github.com/o/r.git")).toBe("o/r");
    expect(ghRepoOf("ssh://git@github.com:22/o/r")).toBe("o/r");
  });

  it("takes the host along for other hosts and rejects unsuitable paths", () => {
    expect(ghRepoOf("https://ghe.example.com/team/app.git")).toBe("ghe.example.com/team/app");
    expect(ghRepoOf("https://github.com/o")).toBeUndefined();
    expect(ghRepoOf("https://gitlab.com/g/sub/r.git")).toBeUndefined();
    expect(ghRepoOf("https://github.com/-x/r")).toBeUndefined();
    expect(ghRepoOf("no url")).toBeUndefined();
  });
});

describe("Comparison link without a PR (FR-MERGE-01)", () => {
  it("derives the web address from https, scp and ssh remotes", () => {
    expect(webBaseOf("https://github.com/owner/app.git")).toBe("https://github.com/owner/app");
    expect(webBaseOf("git@github.com:owner/app.git")).toBe("https://github.com/owner/app");
    expect(webBaseOf("ssh://git@gitea.example.ch:2222/team/app.git")).toBe("https://gitea.example.ch/team/app");
    expect(webBaseOf("https://gitea.example.ch:3000/team/app")).toBe("https://gitea.example.ch:3000/team/app");
    expect(webBaseOf("/srv/git/app.git")).toBeUndefined();
    expect(webBaseOf("https://github.com/owner")).toBeUndefined();
  });

  it("builds GitHub comparisons, GitLab merge requests and Gitea comparisons", () => {
    expect(compareUrlFor("git@github.com:owner/app.git", "main", "orca/job-142")).toBe("https://github.com/owner/app/compare/main...orca/job-142?expand=1");
    expect(compareUrlFor("https://gitlab.com/team/app.git", "main", "orca/job-142")).toBe(
      "https://gitlab.com/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=orca%2Fjob-142&merge_request%5Btarget_branch%5D=main",
    );
    expect(compareUrlFor("ssh://git@gitea.example.ch/team/app.git", "main", "orca/job-142")).toBe(
      "https://gitea.example.ch/team/app/compare/main...orca/job-142",
    );
    expect(compareUrlFor("/srv/git/app.git", "main", "b")).toBeUndefined();
  });

  it("detects GitHub remotes", () => {
    expect(isGithubRemote({ alias: "a", url: "git@github.com:o/a.git", defaultBranch: "main" })).toBe(true);
    expect(isGithubRemote({ alias: "a", url: "https://gitlab.com/o/a.git", defaultBranch: "main" })).toBe(false);
  });
});

describe("References in the prompt", () => {
  it("lists the project's references and asks to follow them", () => {
    const note = orcaNote(assignment({ references: [{ slug: "mira", name: "Mira", kind: "character", imageCount: 3, fileCount: 0 }] }));
    expect(note).toContain("This project has: Mira (character, slug mira, 3 images).");
    expect(note).toContain("call mcp__orca__read_reference and follow it strictly");
  });

  it("tells agents to search the knowledge base, cite entry IDs and turn gaps into questions", () => {
    const note = orcaNote(assignment());
    expect(note).toContain("mcp__orca__knowledge_search");
    expect(note).toContain("cite the entry IDs");
    expect(note).toContain("ask a human with mcp__orca__ask_human");
    expect(note).toContain('sourceKind "human_answer"');
    expect(note).not.toContain("Approved rules of this project");
  });

  it("puts the approved rules of the briefing into the prompt, with the wording of the proactivity", () => {
    const rules = [{ id: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d", title: "Use pnpm", body: "Never\nnpm." }];
    const note = knowledgeNote({ knowledge: { proactivity: "ask", rules } });
    expect(note).toContain("Approved rules of this project (follow them):\n  - [6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d] Use pnpm: Never npm.");
    expect(note).toContain("ask a human before you go on");
    // Rule guard: the rules are also a self-review checklist; without rules there is nothing to check.
    expect(note).toContain("Rule check: before you finish, review your change against the rules above");
    expect(note).toContain("Rule violation [<rule id>]");
    expect(knowledgeNote({ knowledge: { proactivity: "ask", rules: [] } })).not.toContain("Rule check");
    expect(note).toContain("mcp__orca__knowledge_link");
    expect(knowledgeNote({ knowledge: { proactivity: "auto", rules: [] } })).toContain("on your own, without asking first");
    expect(knowledgeNote({ knowledge: { proactivity: "silent", rules: [] } })).toContain("quietly");
    expect(orcaNote(assignment({ knowledge: { proactivity: "hints", rules } }))).toContain("Point out relevant entries");
  });

  it("explains references without any and leaves them out without Files", () => {
    expect(orcaNote(assignment())).toContain("The project has no references yet");
    expect(referencesNote({})).toContain("The project has no references yet");
  });
});

describe("Branches of the predecessor jobs", () => {
  it("builds the git arguments without a shell", () => {
    expect(remoteBranchExistsArgv("/project/app", "orca/job-7")).toEqual(["git", "-C", "/project/app", "rev-parse", "--verify", "--quiet", "refs/remotes/origin/orca/job-7"]);
    expect(mergeBaseBranchArgv("/work/job-9/app", "orca/job-7")).toEqual(["git", "-C", "/work/job-9/app", "merge", "--no-edit", "origin/orca/job-7"]);
    expect(mergeAbortArgv("/work/job-9/app")).toEqual(["git", "-C", "/work/job-9/app", "merge", "--abort"]);
  });

  it("names the predecessor branches in the note, but only if there are any", () => {
    expect(orcaNote(assignment({ baseBranches: ["orca/job-7", "orca/job-8"] }))).toContain("Your branch already contains the results of the predecessor jobs (branches: orca/job-7, orca/job-8).");
    expect(orcaNote(assignment({ baseBranches: [] }))).not.toContain("predecessor jobs");
    expect(orcaNote(assignment())).not.toContain("predecessor jobs");
  });

  it("rejects unsafe base branches", () => {
    expect(validateJob(assignment({ baseBranches: ["--upload-pack=x"] }))).toContain("base branch");
    expect(validateJob(assignment({ baseBranches: ["orca/job-7"] }))).toBeUndefined();
  });
});

describe("Length of the notes", () => {
  it("stays short: every job pays for them", () => {
    expect(orcaNote(assignment()).length).toBeLessThan(5500);
  });
});
