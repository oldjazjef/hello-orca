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
  '{"type":"assistant","message":{"content":[{"type":"text","text":"Ich ändere die Datei."},{"type":"tool_use","name":"Edit","input":{"file_path":"a.ts"}}]}}',
  '{"type":"rate_limit_event","x":1}',
  '{"type":"result","subtype":"success","is_error":false,"result":"Die Funktion ist da.","num_turns":2}',
];

const CODEX_LINES = [
  '{"type":"thread.started","thread_id":"t"}',
  '{"type":"turn.started"}',
  '{"type":"item.started","item":{"id":"i1","type":"command_execution","command":"ls"}}',
  '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"Die Datei ist geändert."}}',
  '{"type":"turn.completed","usage":{"input_tokens":1}}',
];

/** Skript für einen Lauf: Git-Befehle gelingen, `claude` liefert `claude`, `gh`-Verhalten und Commit-Zahl sind steuerbar. */
interface Scenario {
  readonly claude?: Script;
  readonly codex?: Script;
  readonly dirty?: boolean;
  readonly ahead?: string;
  readonly pushExit?: number;
  readonly ghAuthExit?: number;
  readonly prStdout?: string;
  readonly prExit?: number;
  readonly failFetch?: boolean;
  /** Branches, die es im Repository auf dem Remote nicht gibt (`rev-parse` schlägt fehl). */
  readonly missingRemote?: readonly string[];
  /** Gibt es den Branch des Jobs schon auf dem Remote (Plan, Folgeauftrag)? Standard: nein. */
  readonly branchPublished?: boolean;
  readonly mergeConflict?: boolean;
  /** Ausgabe von `gh pr list --head` (offene PRs des Branches); Standard: keiner. */
  readonly openPrs?: string;
  /** Antworten der Push-Versuche der Reihe nach; danach gelingt jeder Push. */
  readonly pushSequence?: readonly Script[];
}

const START = "1".repeat(40);

function scriptFor(scenario: Scenario): (argv: readonly string[]) => Script {
  const pushes = [...(scenario.pushSequence ?? [])];
  return (argv) => {
    if (argv.includes("claude")) {
      return scenario.claude ?? { lines: SUCCESS_LINES };
    }
    if (argv.includes("codex")) {
      return scenario.codex ?? { lines: CODEX_LINES };
    }
    if ((argv.includes("fetch") || argv[0] === "mirror-sync") && scenario.failFetch === true) {
      return { exitCode: 128, stderr: "fatal: could not read from remote repository" };
    }
    if (argv.includes("rev-parse") && argv.includes("--verify")) {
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
    throw new Error("Kein jobResult gesendet");
  }
  return found;
}

async function runJob(scenario: Scenario, overrides: Parameters<typeof assignment>[0] = {}) {
  const env = setup(scenario);
  await env.executor.assign(assignment(overrides), env.send);
  await env.executor.drain();
  return env;
}

describe("DockerJobExecutor: Erfolgsfall mit Änderungen", () => {
  it("legt Worktree an, startet Claude, committet, pusht und liefert den Vergleichslink ohne PR", async () => {
    const { exec, git, sent } = await runJob({});
    const result = resultOf(sent);
    expect(result).toEqual({
      type: "jobResult",
      jobId: JOB_ID,
      status: "succeeded",
      summary: "Die Funktion ist da.",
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

    // Alle Befehle laufen im richtigen Container; Git mit festen Argumenten.
    expect(exec.calls.every((call) => call.container === CONTAINER)).toBe(true);
    const add = exec.callsWith("worktree").find((call) => call.argv.includes("-B"));
    expect(add?.argv).toEqual(["git", "-C", "/project/app", "worktree", "add", "-B", "orca/job-142", "/work/job-142/app", "origin/main"]);
    const commit = exec.callsWith("commit")[0];
    expect(commit?.argv.slice(-4)).toEqual(["-m", "Orca-Job #142: Füge eine Funktion hinzu", "-m", "Orca-Job: #142"]);
    // Netzwerk und Zugangsdaten nur im Git-Sidecar: Mirror-Update vor dem Fetch des Agents, Push mit URL und Jobnummer.
    expect(git.callsOf("mirror-sync")[0]).toEqual({ runnerId: RUNNER_A, argv: ["mirror-sync", "app", "https://github.com/owner/app.git", "main"] });
    expect(git.callsOf("push")).toEqual([{ runnerId: RUNNER_A, argv: ["push", "142", "app", "https://github.com/owner/app.git", "orca/job-142"] }]);
    expect(exec.callsWith("push")).toHaveLength(0);
    expect(exec.callsWith("fetch")[0]?.argv).toEqual(["env", "GIT_TERMINAL_PROMPT=0", "git", "-C", "/project/app", "fetch", "origin"]);
    // Aufräumen: Worktree entfernt, Branch bleibt (kein branch -D).
    expect(exec.callsWith("remove").length).toBe(1);
    expect(exec.calls.some((call) => call.argv.includes("-D"))).toBe(false);
  });

  it("startet Claude im Worktree mit den Argumenten aus job-plan, ohne Shell-Interpolation des Prompts", async () => {
    const { exec } = await runJob({});
    const launch = exec.calls.find((call) => call.argv.includes("claude"));
    expect(launch?.cwd).toBe("/work/job-142/app");
    expect(launch?.argv.slice(0, 4)).toEqual(["setsid", "-w", "sh", "-c"]);
    expect(launch?.argv).toContain("--output-format");
    expect(launch?.argv).toContain("acceptEdits");
    const prompt = launch?.argv.at(-1) ?? "";
    expect(prompt).toContain("Team-Prompt");
    expect(prompt).toContain("Orca-Job: #142");
  });

  it("streamt Text, Werkzeuge und Status; unbekannte Ereignisse erscheinen als Status", async () => {
    const { sent } = await runJob({});
    const texts = outputTexts(sent);
    expect(texts).toContain("Sitzung gestartet.");
    expect(texts).toContain("Ich ändere die Datei.");
    expect(texts.some((text) => text.startsWith('Edit {"file_path"'))).toBe(true);
    expect(texts).toContain("Ereignis «rate_limit_event»");
    const seqs = sent.flatMap((message) => (message.type === "jobOutput" ? [message.seq] : []));
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });
});

describe("DockerJobExecutor: Commit, Push und PR (FR-MERGE-01)", () => {
  it("erstellt keinen PR und keinen Push, wenn es keine Änderungen gibt", async () => {
    const { exec, sent } = await runJob({ dirty: false, ahead: "0" });
    expect(resultOf(sent).repositories).toEqual([{ alias: "app", branch: "orca/job-142", pushed: false, commitCount: 0 }]);
    expect(exec.callsWith("commit")).toHaveLength(0);
    expect(exec.callsWith("push")).toHaveLength(0);
    expect(exec.callsWith("pr")).toHaveLength(0);
  });

  it("erstellt bei verfügbarem und angemeldetem gh einen PR und lässt den Vergleichslink weg", async () => {
    const { exec, git, sent } = await runJob({ ghAuthExit: 0 });
    const [entry] = resultOf(sent).repositories;
    expect(entry).toEqual({ alias: "app", branch: "orca/job-142", pushed: true, commitCount: 1, pullRequestUrl: "https://github.com/owner/app/pull/7" });
    // gh läuft im Sidecar ohne Volumes und ohne Checkout, mit --repo aus der URL.
    const list = git.calls.find((call) => call.argv[1] === "pr" && call.argv[2] === "list");
    expect(list).toEqual({ runnerId: undefined, argv: ["gh", "pr", "list", "--repo", "owner/app", "--head", "orca/job-142", "--state", "open", "--json", "url", "--limit", "1"] });
    const pr = git.calls.find((call) => call.argv[2] === "create");
    expect(pr?.runnerId).toBeUndefined();
    expect(pr?.argv.slice(0, 8)).toEqual(["gh", "pr", "create", "--repo", "owner/app", "--head", "orca/job-142", "--base"]);
    expect(exec.calls.some((call) => call.argv[0] === "gh")).toBe(false);
  });

  it("meldet einen fehlgeschlagenen PR-Aufruf mit Vergleichslink als Ausweichlösung", async () => {
    const { sent } = await runJob({ ghAuthExit: 0, prExit: 1, prStdout: "" });
    const result = resultOf(sent);
    expect(result.status).toBe("succeeded");
    const [entry] = result.repositories;
    expect(entry?.pullRequestUrl).toBeUndefined();
    expect(entry?.compareUrl).toContain("/compare/main...orca/job-142");
    expect(entry?.error).toContain("Pull Request konnte nicht erstellt werden");
  });

  it("erzeugt für einen Nicht-GitHub-Remote nur den Vergleichslink, auch wenn gh angemeldet wäre", async () => {
    const { exec, sent } = await runJob({ ghAuthExit: 0 }, { repositories: [{ alias: "app", url: "https://gitlab.com/team/app.git", defaultBranch: "main" }] });
    expect(resultOf(sent).repositories[0]).toMatchObject({
      pushed: true,
      compareUrl: "https://gitlab.com/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=orca%2Fjob-142&merge_request%5Btarget_branch%5D=main",
    });
    expect(exec.callsWith("pr")).toHaveLength(0);
  });

  it("markiert ein Repository mit fehlgeschlagenem Push als Fehler und den Job als failed", async () => {
    const { sent } = await runJob({ pushExit: 1 });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.repositories[0]).toMatchObject({ pushed: false, commitCount: 1 });
    expect(result.repositories[0]?.error).toContain("Push fehlgeschlagen");
    expect(result.error).toContain("app");
  });
});

describe("DockerJobExecutor: abgelaufener Login", () => {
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

  it("bringt die Logins vor dem Job in den Runner und holt danach Erneuerungen zurück", async () => {
    const { calls, logins } = withLogins();
    const exec = new FakeExec(scriptFor({}));
    const executor = new DockerJobExecutor({ exec, git: new FakeGit(scriptFor({})), config: CONFIG, logger: silentLogger(), agents: new FakeAgents(), logins });
    await executor.assign(assignment(), () => undefined);
    await executor.drain();
    expect(calls).toEqual([`prepare ${CONTAINER}`, `collect ${CONTAINER}`]);
  });

  it("meldet einen abgewiesenen Login als «wartet auf Anmeldung» und führt den Job bei erneuter Zuweisung wirklich neu aus", async () => {
    const { calls, logins } = withLogins();
    const exec = new FakeExec(scriptFor({ claude: { lines: EXPIRED } }));
    const executor = new DockerJobExecutor({ exec, git: new FakeGit(scriptFor({})), config: CONFIG, logger: silentLogger(), agents: new FakeAgents(), logins });
    const sent: JobReportMessage[] = [];
    await executor.assign(assignment(), (message) => sent.push(message));
    await executor.drain();
    const result = resultOf(sent);
    expect(result.loginRequired).toEqual({ provider: "claude" });
    expect(result.error).toContain("nicht mehr angemeldet");
    expect(calls).toContain("reject claude: Failed to authenticate: OAuth session expired and could not be refreshed");
    expect(exec.callsWith("commit")).toHaveLength(0);

    const again: JobReportMessage[] = [];
    await executor.assign(assignment(), (message) => again.push(message));
    await executor.drain();
    expect(again[0]).toEqual({ type: "jobStatus", jobId: JOB_ID, status: "running" });
  });
});

describe("DockerJobExecutor: Fehlerfälle", () => {
  it("schlägt fehl, wenn Claude mit Fehlercode endet, und committet dann nichts", async () => {
    const { exec, sent } = await runJob({ claude: { exitCode: 1, stderr: "boom\nletzte Zeile" } });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("Claude beendete sich mit Code 1");
    expect(result.error).toContain("letzte Zeile");
    expect(exec.callsWith("commit")).toHaveLength(0);
    expect(exec.callsWith("remove").length).toBe(1);
  });

  it("meldet ein erreichtes Nutzungslimit mit dem Schlüsselwort «Nutzungslimit»", async () => {
    const lines = ['{"type":"result","subtype":"error","is_error":true,"result":"Claude AI usage limit reached|1767000000"}'];
    const { sent } = await runJob({ claude: { exitCode: 1, lines } });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("Nutzungslimit");
    expect(outputTexts(sent).some((text) => text.includes("Nutzungslimit"))).toBe(true);
  });

  it("meldet das Nutzungslimit aus rate_limit_event mit Rücksetzzeit an den Server", async () => {
    const lines = [
      '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1767000000,"rateLimitType":"five_hour"}}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"You\'ve hit your limit · resets 3pm (UTC)"}]},"error":"rate_limit"}',
      '{"type":"result","subtype":"success","is_error":true,"result":"You\'ve hit your limit · resets 3pm (UTC)"}',
    ];
    const { exec, sent } = await runJob({ claude: { exitCode: 1, lines } });
    const result = resultOf(sent);
    expect(result.usageLimit).toEqual({ resetsAt: new Date(1767000000 * 1000).toISOString() });
    expect(exec.callsWith("commit")).toHaveLength(0);
  });

  it("ein abgewiesenes Limit, nach dem Claude erfolgreich weiterarbeitet, ist kein Nutzungslimit", async () => {
    const lines = [
      '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1767000000,"rateLimitType":"seven_day_opus"}}',
      '{"type":"result","subtype":"success","is_error":false,"result":"Fertig."}',
    ];
    const { sent } = await runJob({ claude: { exitCode: 0, lines } });
    const result = resultOf(sent);
    expect(result.status).toBe("succeeded");
    expect(result.usageLimit).toBeUndefined();
  });

  it("meldet ein erreichtes Rundenlimit als Fehler", async () => {
    const lines = ['{"type":"result","subtype":"error_max_turns","is_error":true,"result":""}'];
    const { sent } = await runJob({ claude: { exitCode: 0, lines } }, { limits: { timeoutMs: 60_000, maxTurns: 3 } });
    expect(resultOf(sent).error).toBe("Das Rundenlimit von 3 Runden wurde erreicht.");
  });

  it("bricht mit failed ab, wenn ein Git-Schritt scheitert", async () => {
    const { exec, sent } = await runJob({ failFetch: true });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("Mirror-Update von «app» fehlgeschlagen");
    expect(exec.calls.some((call) => call.argv.includes("claude"))).toBe(false);
    expect(exec.callsWith("remove").length).toBe(1);
  });

  it("lehnt ungültige Eingaben ab, ohne etwas im Container zu tun", async () => {
    const { exec, sent, executor } = setup({});
    await executor.assign(assignment({ branch: "--evil" }), (message) => sent.push(message));
    expect(sent).toEqual([{ type: "jobResult", jobId: JOB_ID, status: "failed", error: "Ungültiger Branch-Name «--evil».", repositories: [] }]);
    expect(exec.calls).toHaveLength(0);
  });
});

describe("DockerJobExecutor: Abbruch und Zeitlimit (FR-JOB-08/09)", () => {
  it("beendet Claude bei Abbruch im Container und meldet cancelled", async () => {
    const env = setup({ claude: { hang: true } });
    await env.executor.assign(assignment(), env.send);
    await waitFor(() => env.exec.calls.some((call) => call.argv.includes("claude")));
    await env.executor.cancel({ type: "cancelJob", jobId: JOB_ID, runnerId: RUNNER_A });
    await env.executor.drain();
    const result = resultOf(env.sent);
    expect(result.status).toBe("cancelled");
    expect(result.error).toBeUndefined();
    expect(env.exec.callsWith("push")).toHaveLength(0);
    // Der Prozess im Container bekommt SIGTERM über die PID-Datei.
    expect(env.exec.calls.some((call) => call.argv[0] === "sh" && call.argv.at(-1) === "TERM")).toBe(true);
  });

  it("beendet Claude beim Zeitlimit im Container und meldet failed mit dem Zeitlimit-Grund", async () => {
    const env = setup({ claude: { hang: true } });
    // Der Server garantiert mindestens eine Minute; der Test verkürzt das Limit direkt am Typ `number`.
    await env.executor.assign(assignment({ limits: { timeoutMs: 50, maxTurns: 10 } }), env.send);
    await env.executor.drain();
    const result = resultOf(env.sent);
    expect(result.status).toBe("failed");
    expect(result.error).toBe("Das Zeitlimit des Jobs wurde überschritten.");
    expect(env.exec.calls.some((call) => call.argv[0] === "sh" && call.argv.at(-1) === "TERM")).toBe(true);
    expect(env.exec.callsWith("push")).toHaveLength(0);
  });
});

describe("DockerJobExecutor: Wiederholte Zuweisung", () => {
  it("führt einen bereits beendeten Job nicht noch einmal aus, sondern sendet sein Ergebnis erneut", async () => {
    const env = await runJob({});
    const claudeRuns = env.exec.calls.filter((call) => call.argv.includes("claude")).length;
    const later: JobReportMessage[] = [];
    await env.executor.assign(assignment(), (message) => later.push(message));
    expect(later).toEqual([resultOf(env.sent)]);
    expect(env.exec.calls.filter((call) => call.argv.includes("claude")).length).toBe(claudeRuns);
  });
});

/** Wartet, bis `condition` gilt (kurze Abfrage für laufende Hintergrundaufgaben). */
async function waitFor(condition: () => boolean): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 3000) {
      throw new Error("Zeitüberschreitung im Test");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("Werkzeugkanal im Job", () => {
  it("öffnet den Kanal vor dem Lauf, startet Claude mit der MCP-Konfiguration und schliesst den Kanal danach", async () => {
    const { exec, agents, sent } = await runJob({});
    expect(agents.opened).toEqual([{ jobId: JOB_ID, runnerId: RUNNER_A }]);
    expect(agents.closed).toEqual([JOB_ID]);
    const claude = exec.calls.find((call) => call.argv.includes("claude"));
    expect(claude?.argv).toContain("--mcp-config");
    expect(claude?.argv[claude.argv.indexOf("--mcp-config") + 1]).toBe("/orca/jobs/fake/mcp.json");
    expect(claude?.env).toEqual({ MCP_TOOL_TIMEOUT: String(60 * 60 * 1000) });
    expect(resultOf(sent).status).toBe("succeeded");
  });

  it("meldet einen Fehler, wenn der Kanal nicht geöffnet werden kann, und startet Claude nicht", async () => {
    const env = setup({});
    const broken = new DockerJobExecutor({
      exec: env.exec,
      git: env.git,
      config: CONFIG,
      logger: silentLogger(),
      agents: {
        open: () => Promise.reject(new Error("Socket belegt")),
        close: () => Promise.resolve(),
      },
    });
    await broken.assign(assignment(), env.send);
    await broken.drain();
    expect(resultOf(env.sent)).toMatchObject({ status: "failed", error: "Socket belegt" });
    expect(env.exec.calls.some((call) => call.argv.includes("claude"))).toBe(false);
  });
});

describe("dockerExecArgs", () => {
  it("baut docker exec ohne Shell und mit Arbeitsverzeichnis als eigenes Argument", () => {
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

describe("DockerJobExecutor: Berechtigungsmodi und CLI-Auswahl (Schritt 7a)", () => {
  const READ_ONLY: AgentPermissions = { mode: "read_only", allowedCommands: [] };

  it("read_only: startet Claude nur mit Lesewerkzeugen, committet und pusht nicht", async () => {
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

  it("edit mit Änderungen committet und pusht wie bisher", async () => {
    const { exec, sent } = await runJob({}, { permissions: { mode: "edit", allowedCommands: [] } });
    expect(exec.callsWith("commit").length).toBeGreaterThan(0);
    expect(resultOf(sent).status).toBe("succeeded");
  });

  it("startet mit capability codex die CLI codex im Worktree und committet wie bei Claude", async () => {
    const { exec, sent } = await runJob({}, { capability: "codex", permissions: { mode: "edit", allowedCommands: [] } });
    const launch = exec.calls.find((call) => call.argv.includes("codex"));
    expect(launch?.cwd).toBe("/work/job-142/app");
    expect(launch?.argv).not.toContain("claude");
    expect(launch?.argv).toContain("workspace-write");
    expect(exec.calls.some((call) => call.argv.includes("claude"))).toBe(false);
    expect(outputTexts(sent)).toContain("Die Datei ist geändert.");
    expect(resultOf(sent).summary).toBe("Die Datei ist geändert.");
    expect(exec.callsWith("commit").length).toBeGreaterThan(0);
    expect(resultOf(sent).status).toBe("succeeded");
  });

  it("codex mit read_only committet nie", async () => {
    const { exec, sent } = await runJob({}, { capability: "codex", permissions: READ_ONLY });
    expect(exec.callsWith("codex")).not.toHaveLength(0);
    expect(exec.callsWith("commit")).toHaveLength(0);
    expect(resultOf(sent).status).toBe("succeeded");
  });

  it("schlägt fehl, wenn für die Capability keine CLI existiert, und legt nichts an", async () => {
    const { exec, sent, agents } = await runJob({}, { capability: "gpu" });
    expect(resultOf(sent).status).toBe("failed");
    expect(resultOf(sent).error).toContain("keine CLI für die Capability «gpu»");
    expect(agents.opened).toHaveLength(0);
    expect(exec.calls.some((call) => call.argv.includes("claude") || call.argv.includes("codex"))).toBe(false);
  });

  it("codex mit edit_and_run wird vor dem Start abgelehnt", async () => {
    const { exec, sent } = await runJob({}, { capability: "codex", permissions: { mode: "edit_and_run", allowedCommands: ["pnpm test"] } });
    expect(resultOf(sent).status).toBe("failed");
    expect(resultOf(sent).error).toContain("nicht unterstützt");
    expect(exec.calls.some((call) => call.argv.includes("codex"))).toBe(false);
  });

  it("bricht Codex beim Überschreiten des Rundenlimits ab, weil die CLI es nicht selbst durchsetzt", async () => {
    const lines = [
      '{"type":"turn.started"}',
      '{"type":"turn.started"}',
      '{"type":"turn.started"}',
      '{"type":"turn.completed"}',
    ];
    const { sent } = await runJob({ codex: { lines } }, { capability: "codex", limits: { timeoutMs: 60_000, maxTurns: 2 } });
    expect(resultOf(sent).status).toBe("failed");
    expect(resultOf(sent).error).toBe("Das Rundenlimit von 2 Runden wurde erreicht.");
  });

  it("meldet einen Codex-Fehler mit dem Grund aus turn.failed", async () => {
    const lines = ['{"type":"turn.failed","error":{"message":"Modell weg"}}'];
    const { sent } = await runJob({ codex: { exitCode: 1, lines } }, { capability: "codex" });
    expect(resultOf(sent).error).toBe("Codex meldete einen Fehler: Modell weg");
  });

  it("meldet ein Codex-Nutzungslimit mit dem Schlüsselwort «Nutzungslimit»", async () => {
    const lines = ['{"type":"turn.failed","error":{"message":"You\'ve hit your usage limit."}}'];
    const { sent } = await runJob({ codex: { exitCode: 1, lines } }, { capability: "codex" });
    expect(resultOf(sent).error).toContain("Nutzungslimit");
  });

  it("full startet Claude mit --dangerously-skip-permissions", async () => {
    const { exec } = await runJob({}, { permissions: { mode: "full", allowedCommands: [] } });
    const launch = exec.calls.find((call) => call.argv.includes("claude"));
    expect(launch?.argv).toContain("--dangerously-skip-permissions");
  });

  it("edit_and_run übergibt die freigegebenen Befehle als Bash-Regeln", async () => {
    const { exec } = await runJob({}, { permissions: { mode: "edit_and_run", allowedCommands: ["pnpm test"] } });
    const launch = exec.calls.find((call) => call.argv.includes("claude"));
    expect(launch?.argv).toContain("Bash(pnpm test:*)");
  });
});

describe("DockerJobExecutor: Branches der Vorgänger-Jobs", () => {
  it("führt vorhandene Vorgänger-Branches nach dem Anlegen des Worktrees zusammen und überspringt fehlende", async () => {
    const { exec, sent } = await runJob({ missingRemote: ["orca/job-8"] }, { baseBranches: ["orca/job-7", "orca/job-8"] });
    const merges = exec.callsWith("merge").map((call) => call.argv);
    expect(merges).toEqual([["git", "-C", "/work/job-142/app", "merge", "--no-edit", "origin/orca/job-7"]]);
    const order = exec.calls.map((call) => call.argv.join(" "));
    expect(order.findIndex((line) => line.includes("worktree add"))).toBeLessThan(order.findIndex((line) => line.includes(" merge ")));
    expect(resultOf(sent).status).toBe("succeeded");
    expect(outputTexts(sent).join("\n")).not.toContain("Konflikt");
  });

  it("bricht bei einem Konflikt das Merge ab und lässt den Job mit klarer Meldung fehlschlagen", async () => {
    const { exec, sent } = await runJob({ mergeConflict: true }, { baseBranches: ["orca/job-7"] });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("«orca/job-7»");
    expect(result.error).toContain("«app»");
    expect(exec.callsWith("merge").some((call) => call.argv.includes("--abort"))).toBe(true);
    expect(exec.calls.some((call) => call.argv.includes("claude"))).toBe(false);
  });

  it("führt bei einem Konfliktjob auf bestehendem Branch nichts zusammen", async () => {
    const { exec } = await runJob({}, { existingBranch: true, baseBranches: ["orca/job-7"] });
    expect(exec.callsWith("merge")).toEqual([]);
  });
});

describe("DockerJobExecutor: bestehenden Branch fortsetzen (Plan, Folgeauftrag, Konfliktjob)", () => {
  const PR = "https://github.com/owner/app/pull/7";

  it("setzt einen veröffentlichten Branch fort und nutzt dessen offenen PR, statt einen neuen anzulegen", async () => {
    const { exec, sent } = await runJob({ ghAuthExit: 0, branchPublished: true, openPrs: JSON.stringify([{ url: PR }]) }, { existingBranch: true });
    const worktree = exec.calls.find((call) => call.argv.includes("worktree") && call.argv.includes("add"));
    expect(worktree?.argv).toEqual(["git", "-C", "/project/app", "worktree", "add", "-B", "orca/job-142", "/work/job-142/app", "origin/orca/job-142"]);
    expect(exec.calls.some((call) => call.argv[1] === "pr" && call.argv[2] === "create")).toBe(false);
    expect(resultOf(sent).repositories[0]?.pullRequestUrl).toBe(PR);
  });

  it("schlägt fehl, wenn der Branch eines Konfliktjobs auf dem Remote fehlt", async () => {
    const { sent } = await runJob({}, { existingBranch: true });
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("Der Branch «orca/job-142» fehlt");
  });

  it("Plan: arbeitet lokal auf orca/job-<n>, startet vom gemeinsamen Branch und pusht dorthin, ohne ihn mit sich selbst zu mergen", async () => {
    const { exec, git, sent } = await runJob({ ghAuthExit: 0, openPrs: JSON.stringify([{ url: PR }]) }, { branch: "orca/plan-3", baseBranches: ["orca/plan-3"] });
    const worktree = exec.calls.find((call) => call.argv.includes("worktree") && call.argv.includes("add"));
    expect(worktree?.argv).toEqual(["git", "-C", "/project/app", "worktree", "add", "-B", "orca/job-142", "/work/job-142/app", "origin/orca/plan-3"]);
    expect(exec.calls.filter((call) => call.argv.includes("merge"))).toHaveLength(0);
    expect(git.callsOf("push")[0]?.argv).toEqual(["push", "142", "app", "https://github.com/owner/app.git", "orca/plan-3"]);
    expect(resultOf(sent).repositories[0]).toEqual({ alias: "app", branch: "orca/plan-3", pushed: true, commitCount: 1, pullRequestUrl: PR });
    // Der Prompt nennt den lokalen Branch und den veröffentlichten.
    const launch = exec.calls.find((call) => call.argv.includes("claude"));
    expect(launch?.argv.join(" ")).toContain("«orca/plan-3»");
  });

  it("zählt nur eigene Commits: ohne Änderungen wird nichts gepusht und kein PR geöffnet (reine Prüfung)", async () => {
    const { exec, git, sent } = await runJob({ ghAuthExit: 0, dirty: false, ahead: "0" }, { branch: "orca/plan-3", baseBranches: ["orca/plan-3"] });
    const ahead = exec.callsWith("rev-list")[0];
    expect(ahead?.argv.at(-1)).toBe(`${START}..HEAD`);
    expect(git.callsOf("push")).toHaveLength(0);
    expect(git.calls.some((call) => call.argv[0] === "gh" && call.argv[1] === "pr")).toBe(false);
    const result = resultOf(sent);
    expect(result.status).toBe("succeeded");
    expect(result.repositories[0]).toEqual({ alias: "app", branch: "orca/plan-3", pushed: false, commitCount: 0 });
  });

  it("führt bei abgewiesenem Push den neueren Stand eines parallelen Jobs zusammen und pusht erneut", async () => {
    const rejected = { exitCode: 1, stderr: " ! [rejected]        HEAD -> orca/plan-3 (fetch first)\nerror: failed to push some refs" };
    const { exec, git, sent } = await runJob({ pushSequence: [rejected] }, { branch: "orca/plan-3" });
    expect(git.callsOf("push")).toHaveLength(2);
    // Vor dem zweiten Push wird der Mirror im Sidecar aktualisiert, dann holt der Agent daraus.
    expect(git.callsOf("mirror-sync")).toHaveLength(2);
    expect(exec.calls.some((call) => call.argv.includes("refs/heads/orca/plan-3:refs/remotes/origin/orca/plan-3"))).toBe(true);
    expect(exec.calls.find((call) => call.argv.includes("merge"))?.argv).toEqual(["git", "-C", "/work/job-142/app", "merge", "--no-edit", "origin/orca/plan-3"]);
    expect(resultOf(sent).repositories[0]).toMatchObject({ pushed: true, branch: "orca/plan-3" });
  });

  it("meldet einen Konflikt mit dem parallelen Job als Push-Fehler", async () => {
    const rejected = { exitCode: 1, stderr: " ! [rejected]        HEAD -> orca/plan-3 (fetch first)" };
    const { exec, git, sent } = await runJob({ pushSequence: [rejected], mergeConflict: true }, { branch: "orca/plan-3" });
    expect(git.callsOf("push")).toHaveLength(1);
    expect(exec.calls.some((call) => call.argv.includes("--abort"))).toBe(true);
    const result = resultOf(sent);
    expect(result.status).toBe("failed");
    expect(result.repositories[0]?.error).toContain("nicht ohne Konflikt");
  });
});

describe("DockerJobExecutor: Netzwerk-Allowlist", () => {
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

  it("hängt am Jobende einen Hinweis auf blockierte Hosts an die Ausgabe", async () => {
    const env = withEgress([{ host: "example.com", count: 3, allowable: true }]);
    await env.executor.assign(assignment(), env.send);
    await env.executor.drain();
    expect(outputTexts(env.sent)).toContain("Netzwerk: blockiert wurden example.com (3×) — im Plugin «Netzwerk» freigeben");
    expect(env.queries).toEqual([new Date("2026-01-01T00:00:00Z")]);
  });

  it("schreibt nichts, wenn nichts blockiert wurde, und fragt ohne Proxy nicht nach", async () => {
    const quiet = withEgress([]);
    await quiet.executor.assign(assignment(), quiet.send);
    await quiet.executor.drain();
    expect(outputTexts(quiet.sent)).not.toContain("Netzwerk:");
    const open = withEgress([{ host: "x.example.com", count: 1, allowable: true }], null);
    await open.executor.assign(assignment(), open.send);
    await open.executor.drain();
    expect(open.queries).toEqual([]);
  });

  it("startet Claude mit dem Proxy für den Browser", async () => {
    const env = withEgress([]);
    await env.executor.assign(assignment(), env.send);
    await env.executor.drain();
    const claude = env.exec.callsWith("claude")[0];
    expect(claude?.argv.join("\n")).toContain("--proxy-server");
    expect(claude?.argv.join("\n")).toContain("http://orca-proxy-x:3128");
  });
});
