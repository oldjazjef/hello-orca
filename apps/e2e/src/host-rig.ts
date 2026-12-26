import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  AssignJobMessage,
  JobReportMessage,
  JobResultMessage,
  RepositorySpec,
} from "@orca/protocol";
import { AgentRelay } from "../../host/src/agent-relay.js";
import { ChangeSetExecutor } from "../../host/src/change-set-executor.js";
import { DockerJobExecutor } from "../../host/src/docker-job-executor.js";
import { DEFAULT_JOB_EXECUTOR_CONFIG } from "../../host/src/job-config.js";
import { type Logger, RunnerManager } from "../../host/src/runner-manager.js";
import { FakeGitHub } from "./fake-github.js";
import { LocalDocker, LocalExec, LocalGitSidecar } from "./local-runtime.js";
import { MockLlm } from "./mock-llm.js";

/** Model name the agents ask the mock for. */
export const MOCK_MODEL = "e2e-model";

/** Collects the host's log lines; printed when `ORCA_E2E_VERBOSE` is set. */
export class TestLogger implements Logger {
  readonly lines: string[] = [];
  private readonly verbose = process.env["ORCA_E2E_VERBOSE"] !== undefined;

  info(message: string): void {
    this.log("info", message);
  }

  warn(message: string): void {
    this.log("warn", message);
  }

  error(message: string): void {
    this.log("error", message);
  }

  private log(level: string, message: string): void {
    this.lines.push(`${level}: ${message}`);
    if (this.verbose) {
      console.log(`[host ${level}] ${message}`);
    }
  }
}

/**
 * The host side of hello-orca with its real runner manager, job executor and change set executor on the local
 * runtime (see `local-runtime.ts`), a fake GitHub and a mock model. Without a server: the tests send the messages
 * the server would send.
 */
export class HostRig {
  /** One project for the rig's runners and jobs. */
  readonly projectId = randomUUID();
  readonly root = mkdtempSync("/tmp/oe2e-");
  readonly github = new FakeGitHub();
  readonly llm = new MockLlm();
  readonly logger = new TestLogger();
  readonly docker = new LocalDocker({ root: this.root });
  readonly exec = new LocalExec(this.docker);
  readonly git = new LocalGitSidecar(this.docker, this.github, this.root);
  readonly agents = new AgentRelay({
    runsDir: join(this.root, "run"),
    logger: this.logger,
  });
  readonly manager = new RunnerManager({
    docker: this.docker,
    image: "orca-runner:local",
    mounts: (runnerId) => this.agents.mountsFor(runnerId),
    git: this.git,
    identity: () =>
      Promise.resolve({ name: "hello-orca e2e", email: "e2e@hello-orca.test" }),
    user: undefined,
    logger: this.logger,
    onReport: () => undefined,
    beforeStop: (runnerId) => this.jobs.abandon(runnerId),
    maxRunners: 4,
  });
  readonly jobs = new DockerJobExecutor({
    exec: this.exec,
    git: this.git,
    config: {
      ...DEFAULT_JOB_EXECUTOR_CONFIG,
      outputBatchIntervalMs: 50,
      killGraceMs: 500,
    },
    logger: this.logger,
    agents: this.agents,
    containerOf: (runnerId) => `orca-runner-${runnerId}`,
  });
  readonly changeSets = new ChangeSetExecutor({
    git: this.git,
    logger: this.logger,
  });
  llmUrl = "";
  private jobNumber = 0;

  async start(): Promise<void> {
    await this.github.start();
    this.llmUrl = await this.llm.start();
    // Tool calls of the jobs go nowhere in host-only tests: no server is attached.
    this.agents.attach(() => undefined);
  }

  async stop(): Promise<void> {
    await this.jobs.drain();
    await Promise.all([this.exec.close(), this.git.close()]);
    await this.llm.stop();
    await this.github.stop();
    rmSync(this.root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  }

  /** Starts a runner for the repositories; returns its ID once it is running. */
  async startRunner(repositories: readonly RepositorySpec[]): Promise<string> {
    const runnerId = randomUUID();
    await this.manager.handleStart({
      type: "startRunner",
      runnerId,
      projectId: this.projectId,
      repositories: [...repositories],
      network: { mode: "open" },
    });
    await this.manager.poll();
    const report = this.manager
      .reports()
      .find((candidate) => candidate.runnerId === runnerId);
    if (report?.state !== "running") {
      throw new Error(
        `Runner did not start: ${JSON.stringify(report)}\n${this.logger.lines.join("\n")}`,
      );
    }
    return runnerId;
  }

  /** A job for the runner on the mock model (Claude Code via an Anthropic-compatible endpoint unless `overrides` say otherwise). */
  job(
    runnerId: string,
    repositories: readonly RepositorySpec[],
    instruction: string,
    overrides: Partial<AssignJobMessage> = {},
  ): AssignJobMessage {
    this.jobNumber += 1;
    return {
      type: "assignJob",
      jobId: randomUUID(),
      jobNumber: this.jobNumber,
      projectId: this.projectId,
      runnerId,
      branch: `orca/job-${String(this.jobNumber)}`,
      repositories: [...repositories],
      prompt: {
        team: "E2E team",
        agent: "You are the e2e agent.",
        instruction,
      },
      limits: { timeoutMs: 120_000, maxTurns: 20 },
      capability: "claude",
      permissions: { mode: "edit", allowedCommands: [] },
      commitTrailer: `Orca-Job: #${String(this.jobNumber)}`,
      model: MOCK_MODEL,
      provider: { kind: "anthropic_compatible", baseUrl: this.llmUrl },
      ...overrides,
    };
  }

  /** Runs a job to its end; returns the result and every message the host sent for it. */
  async run(
    job: AssignJobMessage,
  ): Promise<{
    readonly result: JobResultMessage;
    readonly reports: readonly JobReportMessage[];
  }> {
    const reports: JobReportMessage[] = [];
    await this.jobs.assign(job, (message) => reports.push(message));
    await this.jobs.drain();
    const result = reports.find(
      (message): message is JobResultMessage => message.type === "jobResult",
    );
    if (result === undefined) {
      throw new Error(
        `The job sent no result.\n${this.logger.lines.join("\n")}`,
      );
    }
    return { result, reports };
  }
}

/** The job's live output as text (for failure messages). */
export function outputOf(reports: readonly JobReportMessage[]): string {
  return reports
    .flatMap((message) =>
      message.type === "jobOutput"
        ? message.chunks.map((chunk) => `[${chunk.kind}] ${chunk.text}`)
        : [],
    )
    .join("\n");
}
