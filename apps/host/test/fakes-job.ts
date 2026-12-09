import type { AssignJobMessage, JobReportMessage } from "@orca/protocol";
import type { ContainerExec, ExecOptions, ExecProcess, ExecResult } from "../src/container-exec.js";
import type { GitSidecar } from "../src/git-sidecar.js";
import type { AgentChannel, AgentPaths } from "../src/job-executor.js";
import { PROJECT, RUNNER_A } from "./fakes.js";

/** Kanal zum Runner-MCP im Speicher: liefert einen festen Pfad und protokolliert Öffnen und Schliessen. */
export class FakeAgents implements AgentChannel {
  readonly opened: { jobId: string; runnerId: string }[] = [];
  readonly closed: string[] = [];

  open(jobId: string, runnerId: string): Promise<AgentPaths> {
    this.opened.push({ jobId, runnerId });
    return Promise.resolve({ mcpConfigPath: "/orca/jobs/fake/mcp.json", socketPath: "/orca/jobs/fake/agent.sock" });
  }

  close(jobId: string): Promise<void> {
    this.closed.push(jobId);
    return Promise.resolve();
  }
}

export const JOB_ID = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";

/** Ein Job mit einem Repository auf GitHub; Tests verändern Felder über `overrides`. */
export function assignment(overrides: Partial<AssignJobMessage> = {}): AssignJobMessage {
  return {
    type: "assignJob",
    jobId: JOB_ID,
    jobNumber: 142,
    projectId: PROJECT,
    runnerId: RUNNER_A,
    branch: "orca/job-142",
    repositories: [{ alias: "app", url: "https://github.com/owner/app.git", defaultBranch: "main" }],
    prompt: { team: "Team-Prompt", agent: "Agent-Prompt", instruction: "Füge eine Funktion hinzu\nMit Details" },
    limits: { timeoutMs: 60_000, maxTurns: 10 },
    capability: "claude",
    permissions: { mode: "edit", allowedCommands: [] },
    commitTrailer: "Orca-Job: #142",
    ...overrides,
  };
}

/** Antwort eines Befehls im Fake; `lines` werden als Stdout-Zeilen gestreamt, `hang` lässt den Befehl laufen bis zum Signal. */
export interface Script {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly lines?: readonly string[];
  readonly hang?: boolean;
}

export interface RecordedCall {
  readonly container: string;
  readonly argv: readonly string[];
  readonly cwd: string | undefined;
  readonly env: Readonly<Record<string, string>>;
}

/** `ContainerExec` im Speicher: die Antwort kommt aus `script(argv)`, alle Aufrufe werden protokolliert. */
export class FakeExec implements ContainerExec {
  readonly calls: RecordedCall[] = [];
  private hanging: { resolve: (result: ExecResult) => void }[] = [];

  constructor(private readonly script: (argv: readonly string[]) => Script) {}

  start(container: string, argv: readonly string[], options: ExecOptions = {}): ExecProcess {
    this.calls.push({ container, argv, cwd: options.cwd, env: options.env ?? {} });
    const state: { resolve: (result: ExecResult) => void } = { resolve: () => undefined };
    const finished = new Promise<ExecResult>((resolve) => {
      state.resolve = resolve;
    });
    if (isTermSignal(argv)) {
      for (const process of this.hanging.splice(0)) {
        process.resolve({ exitCode: 143, stdout: "", stderr: "" });
      }
    }
    const script = this.script(argv);
    if (script.hang === true) {
      this.hanging.push(state);
    } else {
      setImmediate(() => {
        for (const line of script.lines ?? []) {
          options.onStdout?.(`${line}\n`);
        }
        if (script.stderr !== undefined && script.stderr !== "") {
          options.onStderr?.(script.stderr);
        }
        state.resolve({ exitCode: script.exitCode ?? 0, stdout: script.stdout ?? "", stderr: script.stderr ?? "" });
      });
    }
    return {
      finished,
      kill: () => {
        this.hanging = this.hanging.filter((entry) => entry !== state);
        state.resolve({ exitCode: 143, stdout: "", stderr: "" });
      },
    };
  }

  /** Alle Aufrufe, deren argv `part` (als Element) enthält. */
  callsWith(part: string): RecordedCall[] {
    return this.calls.filter((call) => call.argv.includes(part));
  }
}

function isTermSignal(argv: readonly string[]): boolean {
  return argv[0] === "sh" && argv.length === 5 && argv[4] === "TERM";
}

/** Alle Ausgabe-Chunks als Texte, in Reihenfolge. */
export function outputTexts(messages: readonly JobReportMessage[]): string[] {
  return messages.flatMap((message) => (message.type === "jobOutput" ? message.chunks.map((chunk) => chunk.text) : []));
}

export interface RecordedGitCall {
  /** Runner, dessen Volumes der Sidecar bekommt; `undefined` bei `gh`. */
  readonly runnerId: string | undefined;
  readonly argv: readonly string[];
}

/** `GitSidecar` im Speicher: die Antwort kommt aus `script(argv)`, alle Aufrufe werden protokolliert. */
export class FakeGit implements GitSidecar {
  readonly calls: RecordedGitCall[] = [];

  constructor(private readonly script: (argv: readonly string[]) => Script = () => ({})) {}

  start(runnerId: string | undefined, argv: readonly string[]): ExecProcess {
    this.calls.push({ runnerId, argv });
    const script = this.script(argv);
    const finished = new Promise<ExecResult>((resolve) => {
      setImmediate(() => {
        resolve({ exitCode: script.exitCode ?? 0, stdout: script.stdout ?? "", stderr: script.stderr ?? "" });
      });
    });
    return { finished, kill: () => undefined };
  }

  /** Alle Aufrufe des Sidecar-Befehls `command` (erstes Argument: `mirror-sync`, `push`, `gh`). */
  callsOf(command: string): RecordedGitCall[] {
    return this.calls.filter((call) => call.argv[0] === command);
  }
}
