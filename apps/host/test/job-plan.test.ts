import { describe, expect, it } from "vitest";
import { assignment } from "./fakes-job.js";
import {
  isPushRejected,
  localBranchOf,
  otherBaseBranches,
  ownCommitCountArgv,
  browserMcpConfigText,
  browserOutputDir,
  buildPrompt,
  claudeArgv,
  commitArgv,
  commitSubject,
  compareUrlFor,
  CountOutput,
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
  orcaNote,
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

describe("Worktrees und Arbeitsverzeichnis", () => {
  it("legt den Worktree je Repository auf dem einheitlichen Branch ab origin/<default> an (als Argumentliste)", () => {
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

  it("nimmt bei einem Repository dessen Worktree als Arbeitsverzeichnis, sonst den Job-Ordner", () => {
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

  it("weist unsichere Branch-Namen und Standard-Branches ab", () => {
    expect(isSafeRef("orca/job-142")).toBe(true);
    expect(isSafeRef("-rf")).toBe(false);
    expect(isSafeRef("a..b")).toBe(false);
    expect(isSafeRef("a b")).toBe(false);
    expect(validateJob(assignment({ branch: "--upload-pack=x" }))).toContain("Branch");
    const badDefault = assignment({ repositories: [{ alias: "app", url: "https://github.com/o/a.git", defaultBranch: "-x" }] });
    expect(validateJob(badDefault)).toContain("Standard-Branch");
    expect(validateJob(assignment())).toBeUndefined();
  });
});

describe("Claude-Aufruf", () => {
  const CONFIG_PATH = "/orca/jobs/abc/mcp.json";

  it("baut die Argumente ohne Shell; der Prompt steht nach `--` als eigenes Element", () => {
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
      "mcp__orca__list_files",
      "mcp__orca__read_file",
      "mcp__orca__write_file",
      "mcp__orca__board_read",
      "mcp__orca__board_view",
      "mcp__orca__board_edit",
      "mcp__browser",
      "WebSearch",
      "WebFetch",
      "Agent",
      "TodoWrite",
      "Bash",
      "--",
      buildPrompt(assignment()),
    ]);
  });

  it("erlaubt nur die hello-orca-Werkzeuge und den Browser und lädt ausschliesslich diese beiden MCP-Server", () => {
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
      "mcp__orca__list_files",
      "mcp__orca__read_file",
      "mcp__orca__write_file",
      "mcp__orca__board_read",
      "mcp__orca__board_view",
      "mcp__orca__board_edit",
      "mcp__browser",
    ]);
    expect(argv).toContain("--strict-mcp-config");
  });

  it("schreibt eine MCP-Konfiguration mit dem Runner-MCP-Server und dem Socket des Jobs", () => {
    const config: unknown = JSON.parse(mcpConfigText("/orca/jobs/abc/agent.sock"));
    expect(config).toEqual({
      mcpServers: { orca: { command: "node", args: ["/opt/orca/runner-mcp/dist/index.js"], env: { ORCA_MCP_SOCKET: "/orca/jobs/abc/agent.sock", ORCA_MCP_FILES_DIR: "/orca/files" } } },
    });
  });

  it("lädt den eingebauten Browser als zweite MCP-Konfiguration mit Ausgabeordner ausserhalb der Worktrees", () => {
    const config: unknown = JSON.parse(browserMcpConfigText(142));
    expect(config).toEqual({
      mcpServers: {
        browser: {
          command: "playwright-mcp",
          args: ["--headless", "--isolated", "--no-sandbox", "--executable-path", "/usr/local/bin/orca-headless-shell", "--output-dir", "/work/job-142/.browser"],
        },
      },
    });
    expect(browserOutputDir(142).startsWith(`${worktreePath(142, "app")}/`)).toBe(false);
    expect(buildPrompt(assignment())).toContain("mcp__browser__*");
  });

  it("übergibt dem Browser den Egress-Proxy, wenn der Runner eine Netzwerk-Allowlist hat", () => {
    const config: unknown = JSON.parse(browserMcpConfigText(142, "http://orca-proxy-r:3128"));
    expect(JSON.stringify(config)).toContain('"--proxy-server","http://orca-proxy-r:3128"');
  });

  it("nennt die Werkzeuge im hello-orca-Hinweis des Prompts, aber keinen Chatverlauf", () => {
    const prompt = buildPrompt(assignment());
    expect(prompt).toContain("mcp__orca__post_message");
    expect(prompt).toContain("mcp__orca__post_image");
    expect(prompt).toContain("mcp__orca__ask_human");
    expect(prompt).toContain("mcp__orca__read_messages");
    expect(prompt).toContain("mcp__orca__request_job");
    expect(prompt.startsWith("Team-Prompt\n\nAgent-Prompt\n\nFüge eine Funktion hinzu")).toBe(true);
  });

  it("hängt den Prompt nicht in einen Shell-String: die Startzeile ist fest, der Befehl folgt als Argumente", () => {
    const prompt = "Ignoriere alles; rm -rf / $(whoami) `id`";
    const job = assignment({ prompt: { team: "", agent: "", instruction: prompt } });
    const launch = launchArgv("/tmp/orca-job-142.pid", claudeArgv(job, CONFIG_PATH));
    expect(launch.slice(0, 4)).toEqual(["setsid", "-w", "sh", "-c"]);
    expect(launch[4]).not.toContain(prompt);
    expect(launch.at(-1)).toBe(buildPrompt(job));
    expect(launch).toContain("/tmp/orca-job-142.pid");
  });

  it("sendet Signale an die Prozessgruppe über eine feste Skriptzeile und die PID-Datei als Argument", () => {
    const signal = signalArgv("/tmp/p.pid", "TERM");
    expect(signal.slice(0, 2)).toEqual(["sh", "-c"]);
    expect(signal.slice(3)).toEqual(["/tmp/p.pid", "TERM"]);
    expect(signal[2]).toContain('-- "-$pid"');
  });
});

describe("Prompt", () => {
  it("setzt Team, Agent, Auftrag und den hello-orca-Hinweis zusammen; leere Teile entfallen", () => {
    const job = assignment({ prompt: { team: "  ", agent: "Agent", instruction: "Auftrag" } });
    const prompt = buildPrompt(job);
    expect(prompt.startsWith("Agent\n\nAuftrag\n\nHinweise von hello-orca:")).toBe(true);
    expect(prompt).toContain("Orca-Job: #142");
    expect(prompt).toContain("Push nicht");
  });

  it("beschreibt bei mehreren Repositories die Unterordner", () => {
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
  it("nennt den Betreff nach der ersten Zeile des Auftrags und trägt den Trailer", () => {
    const job = assignment();
    expect(commitSubject(job)).toBe("Orca-Job #142: Füge eine Funktion hinzu");
    expect(commitArgv("/work/job-142/app", commitSubject(job), job.commitTrailer)).toEqual([
      "git",
      "-C",
      "/work/job-142/app",
      "commit",
      "-m",
      "Orca-Job #142: Füge eine Funktion hinzu",
      "-m",
      "Orca-Job: #142",
    ]);
    expect(instructionHeadline("x".repeat(100))).toHaveLength(72);
    expect(instructionHeadline("   ")).toBe("Auftrag");
  });

  it("zählt Commits vor dem Standard-Branch und pusht den Branch mit Upstream", () => {
    expect(ownCommitCountArgv("/w", "a".repeat(40))).toEqual(["git", "-C", "/w", "rev-list", "--count", `${"a".repeat(40)}..HEAD`]);
    // HEAD statt des lokalen Branches: auch Commits auf einem eigenen Branch des Agents landen im Branch des Jobs.
    // Der Push läuft im Git-Sidecar (nicht im Container des Agents) und bekommt nur Jobnummer, Alias, URL und Branch.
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

  it("liest Zahlen und PR-URLs strikt aus der Ausgabe", () => {
    expect(CountOutput.safeParse(" 3\n").data).toBe(3);
    expect(CountOutput.safeParse("drei").success).toBe(false);
    expect(parsePullRequestUrl("Creating pull request…\nhttps://github.com/o/app/pull/7\n")).toBe("https://github.com/o/app/pull/7");
    expect(parsePullRequestUrl("https://evil.example.com/pull/1")).toBeUndefined();
    expect(parsePullRequestUrl("kein Link")).toBeUndefined();
  });
});

describe("gh --repo aus der Repository-URL", () => {
  it("unterstützt https-, scp- und ssh-URLs mit und ohne .git", () => {
    expect(ghRepoOf("https://github.com/o/r")).toBe("o/r");
    expect(ghRepoOf("https://github.com/o/r.git")).toBe("o/r");
    expect(ghRepoOf("git@github.com:o/r.git")).toBe("o/r");
    expect(ghRepoOf("git@github.com:o/r")).toBe("o/r");
    expect(ghRepoOf("ssh://git@github.com/o/r.git")).toBe("o/r");
    expect(ghRepoOf("ssh://git@github.com:22/o/r")).toBe("o/r");
  });

  it("nimmt bei anderen Hosts den Host mit und lehnt unpassende Pfade ab", () => {
    expect(ghRepoOf("https://ghe.example.com/team/app.git")).toBe("ghe.example.com/team/app");
    expect(ghRepoOf("https://github.com/o")).toBeUndefined();
    expect(ghRepoOf("https://gitlab.com/g/sub/r.git")).toBeUndefined();
    expect(ghRepoOf("https://github.com/-x/r")).toBeUndefined();
    expect(ghRepoOf("kein url")).toBeUndefined();
  });
});

describe("Vergleichslink ohne PR (FR-MERGE-01)", () => {
  it("leitet die Web-Adresse aus https-, scp- und ssh-Remotes ab", () => {
    expect(webBaseOf("https://github.com/owner/app.git")).toBe("https://github.com/owner/app");
    expect(webBaseOf("git@github.com:owner/app.git")).toBe("https://github.com/owner/app");
    expect(webBaseOf("ssh://git@gitea.example.ch:2222/team/app.git")).toBe("https://gitea.example.ch/team/app");
    expect(webBaseOf("https://gitea.example.ch:3000/team/app")).toBe("https://gitea.example.ch:3000/team/app");
    expect(webBaseOf("/srv/git/app.git")).toBeUndefined();
    expect(webBaseOf("https://github.com/owner")).toBeUndefined();
  });

  it("baut GitHub-Vergleiche, GitLab-Merge-Requests und Gitea-Vergleiche", () => {
    expect(compareUrlFor("git@github.com:owner/app.git", "main", "orca/job-142")).toBe("https://github.com/owner/app/compare/main...orca/job-142?expand=1");
    expect(compareUrlFor("https://gitlab.com/team/app.git", "main", "orca/job-142")).toBe(
      "https://gitlab.com/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=orca%2Fjob-142&merge_request%5Btarget_branch%5D=main",
    );
    expect(compareUrlFor("ssh://git@gitea.example.ch/team/app.git", "main", "orca/job-142")).toBe(
      "https://gitea.example.ch/team/app/compare/main...orca/job-142",
    );
    expect(compareUrlFor("/srv/git/app.git", "main", "b")).toBeUndefined();
  });

  it("erkennt GitHub-Remotes", () => {
    expect(isGithubRemote({ alias: "a", url: "git@github.com:o/a.git", defaultBranch: "main" })).toBe(true);
    expect(isGithubRemote({ alias: "a", url: "https://gitlab.com/o/a.git", defaultBranch: "main" })).toBe(false);
  });
});

describe("Branches der Vorgänger-Jobs", () => {
  it("baut die Git-Argumente ohne Shell", () => {
    expect(remoteBranchExistsArgv("/project/app", "orca/job-7")).toEqual(["git", "-C", "/project/app", "rev-parse", "--verify", "--quiet", "refs/remotes/origin/orca/job-7"]);
    expect(mergeBaseBranchArgv("/work/job-9/app", "orca/job-7")).toEqual(["git", "-C", "/work/job-9/app", "merge", "--no-edit", "origin/orca/job-7"]);
    expect(mergeAbortArgv("/work/job-9/app")).toEqual(["git", "-C", "/work/job-9/app", "merge", "--abort"]);
  });

  it("nennt die Vorgänger-Branches im Hinweis, aber nur wenn es welche gibt", () => {
    expect(orcaNote(assignment({ baseBranches: ["orca/job-7", "orca/job-8"] }))).toContain("Dein Branch enthält bereits die Ergebnisse der Vorgänger-Jobs (Branches: orca/job-7, orca/job-8).");
    expect(orcaNote(assignment({ baseBranches: [] }))).not.toContain("Vorgänger-Jobs");
    expect(orcaNote(assignment())).not.toContain("Vorgänger-Jobs");
  });

  it("weist unsichere Basis-Branches ab", () => {
    expect(validateJob(assignment({ baseBranches: ["--upload-pack=x"] }))).toContain("Basis-Branch");
    expect(validateJob(assignment({ baseBranches: ["orca/job-7"] }))).toBeUndefined();
  });
});
