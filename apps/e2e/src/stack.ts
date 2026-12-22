import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import {
  ChatMessageListResponse,
  CreateRegistrationTokenResponse,
  EnrollHostResponse,
  Job,
  ModelProvider,
  Project,
  ProjectTeam,
  Runner,
  RunnerListResponse,
  TeamTemplate,
  WorkspaceListResponse,
  ChatMessage,
  JobListResponse,
} from "@orca/protocol";
import postgres from "postgres";
import { z } from "zod";
import { AgentRelay } from "../../host/src/agent-relay.js";
import { ChangeSetExecutor } from "../../host/src/change-set-executor.js";
import { HostClient } from "../../host/src/client.js";
import { DockerJobExecutor } from "../../host/src/docker-job-executor.js";
import { FileBridge } from "../../host/src/file-bridge.js";
import { DEFAULT_JOB_EXECUTOR_CONFIG } from "../../host/src/job-config.js";
import { PullRequestBridge } from "../../host/src/pull-request-bridge.js";
import { RunnerManager } from "../../host/src/runner-manager.js";
import { readHostVersion } from "../../host/src/version.js";
import { HostRig, MOCK_MODEL } from "./host-rig.js";

// The whole of hello-orca: the built server as its own process on a fresh database, the host in this process with its
// real client, runner manager, job and change set executors, tool relay and file bridge on the local runtime, Claude
// Code (or Codex) against the mock model, and the fake GitHub. Tests drive it through the server's HTTP API like the web
// client does.

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const SERVER_MAIN = join(REPO_ROOT, "apps/server/dist/main.js");

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  await new Promise<void>((done) => {
    server.close(() => {
      done();
    });
  });
  if (address === null || typeof address === "string") {
    throw new Error("No free port.");
  }
  return address.port;
}

export async function until<T>(
  what: string,
  probe: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 60_000,
  intervalMs = 250,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: Error | undefined;
  for (;;) {
    try {
      const value = await probe();
      if (value !== undefined) {
        return value;
      }
    } catch (error: unknown) {
      last = error instanceof Error ? error : new Error(String(error));
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Timed out waiting for ${what}${last === undefined ? "" : `: ${last.message}`}`,
      );
    }
    await new Promise((done) => setTimeout(done, intervalMs));
  }
}

export interface ApiResponse {
  readonly status: number;
  readonly body: unknown;
}

/** The server's HTTP API with the session cookie of the admin. */
export class Api {
  cookie: string | undefined;

  constructor(readonly baseUrl: string) {}

  async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<ApiResponse> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(this.cookie === undefined ? {} : { cookie: this.cookie }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const cookie = response.headers.getSetCookie()[0]?.split(";")[0];
    if (cookie !== undefined && this.cookie === undefined) {
      this.cookie = cookie;
    }
    const text = await response.text();
    return {
      status: response.status,
      body: text === "" ? undefined : JSON.parse(text),
    };
  }

  /** Like `request`, but fails on a status outside 2xx. */
  async ok(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.request(method, path, body);
    if (response.status < 200 || response.status >= 300) {
      throw new Error(
        `${method} ${path} → ${String(response.status)}: ${JSON.stringify(response.body)}`,
      );
    }
    return response.body;
  }
}

export interface ProjectSetup {
  readonly projectId: string;
  readonly repo: string;
  /** Path prefix of the project's API. */
  readonly path: string;
}

export class Stack {
  readonly rig = new HostRig();
  api = new Api("");
  workspaceId = "";
  providerId = "";
  hostId = "";
  private serverProcess: ChildProcess | undefined;
  private readonly serverLog: string[] = [];
  private host: HostClient | undefined;
  private readonly hostAbort = new AbortController();
  private hostRun: Promise<void> | undefined;
  private poller: NodeJS.Timeout | undefined;
  private sql: postgres.Sql | undefined;

  async start(): Promise<void> {
    if (!existsSync(SERVER_MAIN)) {
      throw new Error(
        `The server is not built (${SERVER_MAIN}). Run: pnpm --filter @orca/server build`,
      );
    }
    await this.rig.start();
    const databaseUrl = await this.freshDatabase();
    const port = await freePort();
    const dataDir = join(this.rig.root, "server-data");
    mkdirSync(dataDir, { recursive: true });
    const env: Record<string, string> = {
      PATH: process.env["PATH"] ?? "/usr/bin:/bin",
      NODE_ENV: "test",
      PORT: String(port),
      DATABASE_URL: databaseUrl,
      ORCA_PUBLIC_URL: `http://127.0.0.1:${String(port)}`,
      ORCA_TLS_MODE: "off",
      ORCA_DATA_DIR: dataDir,
      ORCA_UPDATE_CHECK: "off",
      ORCA_AUTO_MERGE_INTERVAL_MS: "1000",
      ORCA_HOST_HEARTBEAT_INTERVAL_MS: "2000",
      ORCA_HOST_SWEEP_INTERVAL_MS: "1000",
      ORCA_JOB_WATCHDOG_INTERVAL_MS: "2000",
      ORCA_LOGIN_RATE_LIMIT: "1000",
    };
    const child = spawn(process.execPath, [SERVER_MAIN], {
      cwd: join(REPO_ROOT, "apps/server"),
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const collect = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      this.serverLog.push(text);
      if (process.env["ORCA_E2E_VERBOSE"] !== undefined) {
        process.stdout.write(`[server] ${text}`);
      }
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    this.serverProcess = child;
    this.api = new Api(`http://127.0.0.1:${String(port)}`);
    await until("the server", async () => {
      if (child.exitCode !== null) {
        throw new Error(
          `The server ended with ${String(child.exitCode)}:\n${this.serverLog.join("")}`,
        );
      }
      const response = await fetch(`${this.api.baseUrl}/api/health`).catch(
        () => undefined,
      );
      return response?.ok === true ? true : undefined;
    });
    await this.setup();
    await this.connectHost();
  }

  async stop(): Promise<void> {
    if (this.poller !== undefined) {
      clearInterval(this.poller);
    }
    this.hostAbort.abort();
    await this.hostRun?.catch(() => undefined);
    // The server first: its data folder is inside the rig's folder, which `rig.stop()` deletes.
    const child = this.serverProcess;
    if (child?.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((done) => child.once("exit", done));
    }
    await this.rig.stop();
    await this.sql?.end();
  }

  /** The server's log so far (for failure messages). */
  serverOutput(): string {
    return this.serverLog.join("");
  }

  /** A new database `orca_e2e` next to the one in `DATABASE_URL`, so the tests never touch other data. */
  private async freshDatabase(): Promise<string> {
    const base =
      process.env["ORCA_E2E_DATABASE_URL"] ?? process.env["DATABASE_URL"];
    if (base === undefined) {
      throw new Error(
        "DATABASE_URL (or ORCA_E2E_DATABASE_URL) is missing: the stack tests need PostgreSQL.",
      );
    }
    const admin = postgres(base, { max: 1, onnotice: () => undefined });
    try {
      await admin.unsafe("DROP DATABASE IF EXISTS orca_e2e WITH (FORCE)");
      await admin.unsafe("CREATE DATABASE orca_e2e");
    } finally {
      await admin.end();
    }
    const url = new URL(base);
    url.pathname = "/orca_e2e";
    this.sql = postgres(url.toString(), { max: 1, onnotice: () => undefined });
    return url.toString();
  }

  /** Database of the server, for assertions the API does not expose. */
  db(): postgres.Sql {
    if (this.sql === undefined) {
      throw new Error("No database yet.");
    }
    return this.sql;
  }

  private async setup(): Promise<void> {
    await this.api.ok("POST", "/api/setup", {
      instanceName: "E2E",
      adminEmail: "admin@e2e.test",
      adminDisplayName: "Ada Admin",
      password: "a-long-e2e-password",
      publicUrl: this.api.baseUrl,
      workspaceName: "E2E workspace",
    });
    const workspace = WorkspaceListResponse.parse(
      await this.api.ok("GET", "/api/workspaces"),
    ).workspaces[0];
    if (workspace === undefined) {
      throw new Error("No workspace after the setup.");
    }
    this.workspaceId = workspace.id;
    const provider = ModelProvider.parse(
      await this.api.ok(
        "POST",
        `/api/workspaces/${this.workspaceId}/model-providers`,
        {
          name: "Mock model",
          kind: "anthropic_compatible",
          baseUrl: this.rig.llmUrl,
        },
      ),
    );
    this.providerId = provider.id;
  }

  /** Enrolls a host and runs the host's real client with the local runtime. */
  private async connectHost(): Promise<void> {
    const token = CreateRegistrationTokenResponse.parse(
      await this.api.ok(
        "POST",
        `/api/workspaces/${this.workspaceId}/hosts/registration-tokens`,
        {},
      ),
    );
    const registrationToken = token.join.split("/hosts/join/")[1];
    if (registrationToken === undefined) {
      throw new Error("Join command without a token.");
    }
    const enrolled = EnrollHostResponse.parse(
      await this.api.ok("POST", "/api/hosts/enroll", {
        registrationToken,
        name: "e2e-host",
      }),
    );
    this.hostId = enrolled.hostId;
    const { rig } = this;
    const files = new FileBridge({
      serverUrl: this.api.baseUrl,
      hostId: enrolled.hostId,
      hostToken: enrolled.hostToken,
    });
    const agents = new AgentRelay({
      runsDir: join(rig.root, "host-run"),
      logger: rig.logger,
      files,
      pullRequests: new PullRequestBridge({ git: () => rig.git }),
    });
    const clientRef: { current: HostClient | undefined } = {
      current: undefined,
    };
    const manager = new RunnerManager({
      docker: rig.docker,
      image: "orca-runner:local",
      mounts: (runnerId) => agents.mountsFor(runnerId),
      git: rig.git,
      identity: () =>
        Promise.resolve({
          name: "hello-orca e2e",
          email: "e2e@hello-orca.test",
        }),
      user: undefined,
      logger: rig.logger,
      onRemoved: (runnerId) => {
        agents.removeRunner(runnerId);
      },
      onReport: (report) => {
        clientRef.current?.send({ type: "runnerStatus", ...report });
      },
    });
    const client = new HostClient({
      serverUrl: this.api.baseUrl,
      hostId: enrolled.hostId,
      hostToken: enrolled.hostToken,
      version: readHostVersion(),
      manager,
      jobs: new DockerJobExecutor({
        exec: rig.exec,
        git: rig.git,
        config: {
          ...DEFAULT_JOB_EXECUTOR_CONFIG,
          outputBatchIntervalMs: 100,
          killGraceMs: 500,
        },
        logger: rig.logger,
        agents,
        egress: manager,
      }),
      changeSets: new ChangeSetExecutor({ git: rig.git, logger: rig.logger }),
      agents,
      collectCapabilities: () =>
        Promise.resolve([{ name: "claude", version: "e2e" }]),
      resources: () => ({ cpus: 4, memoryMb: 8192 }),
      logger: rig.logger,
      onStatus: () => undefined,
    });
    clientRef.current = client;
    this.host = client;
    this.hostRun = client.run(this.hostAbort.signal);
    this.poller = setInterval(() => {
      void manager.poll().catch(() => undefined);
    }, 500);
    await until("the host to be online", async () => {
      const hosts = z
        .object({
          hosts: z.array(z.object({ id: z.string(), status: z.string() })),
        })
        .parse(
          await this.api.ok("GET", `/api/workspaces/${this.workspaceId}/hosts`),
        );
      return hosts.hosts.find(
        (host) => host.id === enrolled.hostId && host.status === "online",
      );
    });
  }

  /**
   * A project with one repository on the fake GitHub, a team with the agent `@dev` on the mock model, the coordinator on
   * the mock model too, and a running runner.
   */
  async project(
    name: string,
    files: Readonly<Record<string, string>>,
    merge: {
      autoMerge: boolean;
      mergeMethod?: "merge" | "squash" | "rebase";
    } = { autoMerge: false },
  ): Promise<ProjectSetup> {
    const repo = `e2e/${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    const url = this.rig.github.createRepo(repo, files);
    const project = Project.parse(
      await this.api.ok(
        "POST",
        `/api/workspaces/${this.workspaceId}/projects`,
        { name },
      ),
    );
    const path = `/api/workspaces/${this.workspaceId}/projects/${project.id}`;
    await this.api.ok("POST", `${path}/repositories`, {
      url,
      alias: "app",
      defaultBranch: "main",
    });
    const template = TeamTemplate.parse(
      await this.api.ok(
        "POST",
        `/api/workspaces/${this.workspaceId}/team-templates`,
        {
          name: `Dev ${name}`,
          handle: `dev-${project.id.slice(0, 6)}`,
          task: "Build the app",
          goal: "Working software",
          description: "Developers",
          workingMode: "Small steps",
          agents: [
            {
              name: "Dev",
              handle: "dev",
              rolePrompt: "You write code.",
              capability: "claude",
              repositoryAliases: [],
              providerId: this.providerId,
              model: MOCK_MODEL,
            },
          ],
        },
      ),
    );
    ProjectTeam.parse(
      await this.api.ok("POST", `${path}/teams`, {
        templateId: template.id,
        handle: "devs",
      }),
    );
    const coordinator = z
      .looseObject({
        planApprovalRequired: z.boolean(),
        maxParallelJobs: z.number(),
        prompt: z.string(),
      })
      .parse(await this.api.ok("GET", `${path}/coordinator`));
    await this.api.ok("PUT", `${path}/coordinator`, {
      planApprovalRequired: false,
      maxParallelJobs: coordinator.maxParallelJobs,
      prompt: coordinator.prompt,
      model: MOCK_MODEL,
      providerId: this.providerId,
    });
    await this.api.ok("PUT", `${path}/merge-settings`, {
      mergeOrder: [],
      mergeMethod: merge.mergeMethod ?? "merge",
      membersMayMerge: false,
      autoMerge: merge.autoMerge,
    });
    const runner = Runner.parse(
      await this.api.ok("POST", `${path}/runners`, { hostId: this.hostId }),
    );
    await until("the runner to run", async () =>
      RunnerListResponse.parse(
        await this.api.ok("GET", `${path}/runners`),
      ).runners.find((row) => row.id === runner.id && row.state === "running"),
    );
    return { projectId: project.id, repo, path };
  }

  async post(
    project: ProjectSetup,
    body: string,
    threadId: string | null = null,
  ): Promise<ChatMessage> {
    return ChatMessage.parse(
      await this.api.ok("POST", `${project.path}/messages`, { body, threadId }),
    );
  }

  async messages(
    project: ProjectSetup,
    query = "",
  ): Promise<ChatMessageListResponse> {
    return ChatMessageListResponse.parse(
      await this.api.ok("GET", `${project.path}/messages${query}`),
    );
  }

  async jobs(project: ProjectSetup): Promise<Job[]> {
    return JobListResponse.parse(
      await this.api.ok("GET", `${project.path}/jobs`),
    ).jobs;
  }

  /** Waits for the job whose instruction contains `text` to reach one of the statuses. */
  async jobUntil(
    project: ProjectSetup,
    text: string,
    statuses: readonly string[],
    timeoutMs = 90_000,
  ): Promise<Job> {
    try {
      return await until(
        `a job "${text}" in ${statuses.join("/")}`,
        async () =>
          (await this.jobs(project)).find(
            (job) =>
              job.instruction.includes(text) && statuses.includes(job.status),
          ),
        timeoutMs,
      );
    } catch (error: unknown) {
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}\n${await this.describe(project)}`,
        { cause: error },
      );
    }
  }

  /** Jobs, chat and model calls of a project, for failure messages. */
  async describe(project: ProjectSetup): Promise<string> {
    const jobs = (await this.jobs(project)).map(
      (job) =>
        `#${String(job.number)}.${String(job.attempt)} ${job.status} ${job.coordinator ? "[coordinator] " : ""}${job.branch} ${job.queueReason ?? ""} ${job.error ?? ""} :: ${job.instruction.slice(0, 120).replace(/\n/g, " ")}`,
    );
    const chat = (await this.messages(project)).messages.map(
      (message) =>
        `${message.authorName ?? message.kind}: ${message.body.slice(0, 200).replace(/\n/g, " ")}`,
    );
    const calls = this.rig.llm.calls.map(
      (call) =>
        `${call.match} step ${String(call.step)}: ${call.toolResults.join(" | ").slice(0, 200).replace(/\n/g, " ")}`,
    );
    return [
      "Jobs:",
      ...jobs,
      "Chat:",
      ...chat,
      "Model calls:",
      ...calls,
      `Unmatched model requests: ${String(this.rig.llm.unmatched)}`,
      "Host log (last 30):",
      ...this.rig.logger.lines.slice(-30),
    ].join("\n");
  }
}
