import {
  HelloMessage,
  HOST_PROTOCOL_VERSION,
  HostToServerMessage,
  parseWireMessage,
  type ServerToHostMessage,
} from "@orca/protocol";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import { createConnection } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_SOCKET_NAME, AgentRelay } from "../src/agent-relay.js";
import { backoffDelay, connectUrl, DEFAULT_BACKOFF, FatalHostError, HostClient, type StatusUpdate } from "../src/client.js";
import type { JobExecutor, JobSender } from "../src/job-executor.js";
import { RunnerManager } from "../src/runner-manager.js";
import { collectReports, FakeDocker, PROJECT, RUNNER_A, silentLogger } from "./fakes.js";
import { FakeGit, JOB_ID } from "./fakes-job.js";

const HOST_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";

/** A fake server: records connections and received (parsed) messages, `onConnection` controls the behavior. */
class FakeServer {
  readonly connections: WebSocket[] = [];
  readonly received: HostToServerMessage[] = [];

  private constructor(
    private readonly wss: WebSocketServer,
    readonly url: string,
  ) {}

  static async start(onConnection: (ws: WebSocket, index: number) => void): Promise<FakeServer> {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((resolve) => {
      wss.once("listening", resolve);
    });
    const address = wss.address();
    if (address === null || typeof address === "string") {
      throw new Error("Unexpected address");
    }
    const server = new FakeServer(wss, `http://127.0.0.1:${String(address.port)}`);
    wss.on("connection", (ws) => {
      const index = server.connections.length;
      server.connections.push(ws);
      ws.on("message", (data: RawData) => {
        const message = parseWireMessage(HostToServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "");
        if (message !== undefined) {
          server.received.push(message);
        }
      });
      onConnection(ws, index);
    });
    return server;
  }

  close(): void {
    for (const client of this.wss.clients) {
      client.terminate();
    }
    this.wss.close();
  }
}

function send(ws: WebSocket, message: ServerToHostMessage): void {
  ws.send(JSON.stringify(message));
}

const welcome: ServerToHostMessage = {
  type: "welcome",
  protocolVersion: HOST_PROTOCOL_VERSION,
  heartbeatIntervalMs: 100,
  settings: { maxRunners: 2, paused: false },
};

async function waitUntil(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("Timeout in the test");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const servers: FakeServer[] = [];
const controllers: AbortController[] = [];
afterEach(() => {
  for (const controller of controllers.splice(0)) {
    controller.abort();
  }
  for (const server of servers.splice(0)) {
    server.close();
  }
});

function setup(server: FakeServer, backoff = { initialMs: 20, maxMs: 80, factor: 2, jitter: 0 }, jobs?: JobExecutor, agents?: AgentRelay) {
  servers.push(server);
  const docker = new FakeDocker();
  const sink = collectReports();
  const holder: { client: HostClient | undefined } = { client: undefined };
  const manager = new RunnerManager({
    docker,
    image: "orca-runner",
    mounts: () => [],
    git: new FakeGit(),
    user: undefined,
    logger: silentLogger(),
    onReport: (report) => {
      sink.onReport(report);
      holder.client?.send({ type: "runnerStatus", ...report });
    },
  });
  const statuses: StatusUpdate[] = [];
  const client = new HostClient({
    serverUrl: server.url,
    hostId: HOST_ID,
    hostToken: "host-token",
    version: "9.9.9",
    manager,
    collectCapabilities: () => Promise.resolve([{ name: "claude", version: "2.0.0" }]),
    resources: () => ({ cpus: 2, memoryMb: 1024 }),
    logger: silentLogger(),
    onStatus: (update) => statuses.push(update),
    backoff,
    welcomeTimeoutMs: 500,
    ...(jobs === undefined ? {} : { jobs }),
    ...(agents === undefined ? {} : { agents }),
  });
  holder.client = client;
  const controller = new AbortController();
  controllers.push(controller);
  const done = client.run(controller.signal);
  return { client, docker, manager, statuses, controller, done };
}

describe("backoffDelay", () => {
  it("grows exponentially, is capped and scatters with jitter", () => {
    const options = { initialMs: 1000, maxMs: 10_000, factor: 2, jitter: 0 };
    expect([0, 1, 2, 3, 4, 5].map((attempt) => backoffDelay(attempt, options))).toEqual([1000, 2000, 4000, 8000, 10_000, 10_000]);
    const jittery = { ...options, jitter: 0.2 };
    expect(backoffDelay(0, jittery, () => 0)).toBe(800);
    expect(backoffDelay(0, jittery, () => 1)).toBe(1200);
    expect(backoffDelay(10, jittery, () => 1)).toBe(10_000);
    expect(DEFAULT_BACKOFF.maxMs).toBe(60_000);
  });

  it("turns the server URL into the WebSocket URL", () => {
    expect(connectUrl("https://orca.example.com")).toBe("wss://orca.example.com/api/hosts/connect");
    expect(connectUrl("http://localhost:3000")).toBe("ws://localhost:3000/api/hosts/connect");
  });
});

describe("HostClient", () => {
  it("sends a valid hello, accepts welcome and sends heartbeats", async () => {
    const server = await FakeServer.start((ws) => {
      ws.on("message", (data: RawData) => {
        const message = parseWireMessage(HostToServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "");
        if (message?.type === "hello") {
          send(ws, welcome);
        } else if (message?.type === "heartbeat") {
          send(ws, { type: "heartbeatAck" });
        }
      });
    });
    const { statuses } = setup(server);
    await waitUntil(() => server.received.filter((m) => m.type === "heartbeat").length >= 2);
    const hello = HelloMessage.parse(server.received[0]);
    expect(hello).toMatchObject({
      hostId: HOST_ID,
      token: "host-token",
      version: "9.9.9",
      protocolVersion: HOST_PROTOCOL_VERSION,
      capabilities: [{ name: "claude", version: "2.0.0" }],
      resources: { cpus: 2, memoryMb: 1024 },
      runners: [],
    });
    expect(statuses.some((s) => s.state === "connected")).toBe(true);
  });

  it("reconnects with backoff after a drop and shows the status", async () => {
    const times: number[] = [];
    const server = await FakeServer.start((ws, index) => {
      times.push(Date.now());
      ws.on("message", () => {
        if (index < 2) {
          ws.close(1011, "broken"); // the first two connections drop without welcome
        } else {
          send(ws, welcome);
        }
      });
    });
    const { statuses } = setup(server);
    await waitUntil(() => statuses.some((s) => s.state === "connected"));
    expect(server.connections).toHaveLength(3);
    const gaps = [(times[1] ?? 0) - (times[0] ?? 0), (times[2] ?? 0) - (times[1] ?? 0)];
    expect(gaps[0]).toBeGreaterThanOrEqual(15);
    expect(gaps[1]).toBeGreaterThanOrEqual(35); // the second wait time is longer (40 instead of 20 ms)
    const disconnected = statuses.filter((s) => s.state === "disconnected");
    expect(disconnected.length).toBeGreaterThanOrEqual(2);
    expect(disconnected[0]?.detail).toContain("New attempt");
  });

  it("reconnects if the server drops after welcome, and then sends hello again with the runner state", async () => {
    const server = await FakeServer.start((ws, index) => {
      ws.on("message", (data: RawData) => {
        const message = parseWireMessage(HostToServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "");
        if (message?.type === "hello") {
          send(ws, welcome);
          if (index === 0) {
            send(ws, { type: "startRunner", runnerId: RUNNER_A, projectId: PROJECT, repositories: [], network: { mode: "open" } });
            setTimeout(() => {
              ws.terminate();
            }, 150);
          }
        }
      });
    });
    const { docker } = setup(server);
    await waitUntil(() => server.received.filter((m) => m.type === "hello").length >= 2);
    expect(docker.started).toHaveLength(1);
    const second = server.received.filter((m) => m.type === "hello")[1];
    expect(HelloMessage.parse(second).runners).toEqual([{ runnerId: RUNNER_A, state: "starting" }]);
    // The state change was reported as runnerStatus.
    expect(server.received.some((m) => m.type === "runnerStatus" && m.runnerId === RUNNER_A && m.state === "starting")).toBe(true);
  });

  it("executes stopRunner and adopts settings", async () => {
    const server = await FakeServer.start((ws) => {
      ws.on("message", (data: RawData) => {
        if (parseWireMessage(HostToServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "")?.type === "hello") {
          send(ws, welcome);
          send(ws, { type: "startRunner", runnerId: RUNNER_A, projectId: PROJECT, repositories: [], network: { mode: "open" } });
        }
      });
    });
    const { docker, manager } = setup(server);
    await waitUntil(() => docker.started.length === 1);
    const ws = server.connections[0];
    if (ws === undefined) {
      throw new Error("no connection");
    }
    send(ws, { type: "settings", maxRunners: 1, paused: true });
    send(ws, { type: "stopRunner", runnerId: RUNNER_A });
    await waitUntil(() => docker.removed.length === 1);
    await waitUntil(() => server.received.some((m) => m.type === "runnerStatus" && m.state === "stopped"));
    expect(manager.activeCount()).toBe(0);
  });

  it("accepts assignJob and reports running, then failed with the placeholder reason (JobExecutorStub)", async () => {
    const jobId = "7d2b9c2a-0b20-4e75-8b8f-3f4a5b6c7d8e";
    const server = await FakeServer.start((ws) => {
      ws.on("message", (data: RawData) => {
        if (parseWireMessage(HostToServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "")?.type === "hello") {
          send(ws, welcome);
          send(ws, {
            type: "assignJob",
            jobId,
            jobNumber: 1,
            projectId: PROJECT,
            runnerId: RUNNER_A,
            branch: "orca/job-1",
            repositories: [],
            prompt: { team: "", agent: "", instruction: "hello" },
            limits: { timeoutMs: 60_000, maxTurns: 5 },
            capability: "claude",
            permissions: { mode: "edit", allowedCommands: [] },
            commitTrailer: "Orca-Job: #1",
          });
        }
      });
    });
    setup(server);
    await waitUntil(() => server.received.filter((m) => m.type === "jobStatus").length === 2);
    const reports = server.received.filter((m) => m.type === "jobStatus");
    expect(reports).toEqual([
      { type: "jobStatus", jobId, status: "running" },
      { type: "jobStatus", jobId, status: "failed", error: "Execution follows in a later step" },
    ]);
  });

  it("buffers job messages without a connection and delivers them in order after welcome (FR-SRV-09)", async () => {
    const jobId = "7d2b9c2a-0b20-4e75-8b8f-3f4a5b6c7d8e";
    const holder: { send?: JobSender } = {};
    const jobs: JobExecutor = {
      assign: (_job, sender) => {
        holder.send = sender;
        return Promise.resolve();
      },
      cancel: () => Promise.resolve(),
    };
    const server = await FakeServer.start((ws) => {
      ws.on("message", (data: RawData) => {
        if (parseWireMessage(HostToServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "")?.type === "hello") {
          // No welcome: the host counts as not connected until the test sends it.
          send(ws, {
            type: "assignJob",
            jobId,
            jobNumber: 1,
            projectId: PROJECT,
            runnerId: RUNNER_A,
            branch: "orca/job-1",
            repositories: [],
            prompt: { team: "", agent: "", instruction: "hello" },
            limits: { timeoutMs: 60_000, maxTurns: 5 },
            capability: "claude",
            permissions: { mode: "edit", allowedCommands: [] },
            commitTrailer: "Orca-Job: #1",
          });
        }
      });
    });
    setup(server, undefined, jobs);
    await waitUntil(() => holder.send !== undefined);
    holder.send?.({ type: "jobStatus", jobId, status: "running" });
    holder.send?.({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "Hello" }] });
    holder.send?.({ type: "jobResult", jobId, status: "succeeded", repositories: [] });
    expect(server.received.some((m) => m.type === "jobResult")).toBe(false);

    const socket = server.connections[0];
    if (socket === undefined) {
      throw new Error("No connection");
    }
    send(socket, welcome);
    await waitUntil(() => server.received.some((m) => m.type === "jobResult"));
    expect(server.received.filter((m) => m.type === "jobStatus" || m.type === "jobOutput" || m.type === "jobResult")).toEqual([
      { type: "jobStatus", jobId, status: "running" },
      { type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "Hello" }] },
      { type: "jobResult", jobId, status: "succeeded", repositories: [] },
    ]);
  });

  it("ends on a final reject (wrong token) and does not retry", async () => {
    const server = await FakeServer.start((ws) => {
      ws.on("message", () => {
        send(ws, { type: "reject", code: "unauthorized", reason: "Invalid token." });
        ws.close(4401, "Invalid token.");
      });
    });
    const { done } = setup(server);
    await expect(done).rejects.toThrow(FatalHostError);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(server.connections).toHaveLength(1);
  });

  it("does not give up on a reject because of protocol errors but reconnects", async () => {
    const server = await FakeServer.start((ws, index) => {
      ws.on("message", () => {
        if (index === 0) {
          send(ws, { type: "reject", code: "protocol_violation", reason: "Invalid." });
          ws.close(4400);
        } else {
          send(ws, welcome);
        }
      });
    });
    const { statuses } = setup(server);
    await waitUntil(() => statuses.some((s) => s.state === "connected"));
    expect(server.connections.length).toBeGreaterThanOrEqual(2);
  });

  it("detects a dead server without responses (watchdog) and reconnects", async () => {
    const server = await FakeServer.start((ws) => {
      ws.on("message", (data: RawData) => {
        if (parseWireMessage(HostToServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "")?.type === "hello") {
          send(ws, welcome); // afterwards never a response to heartbeats again
        }
      });
    });
    setup(server);
    await waitUntil(() => server.connections.length >= 2, 6000);
  });

  it("ends cleanly when aborted", async () => {
    const server = await FakeServer.start((ws) => {
      ws.on("message", () => {
        send(ws, welcome);
      });
    });
    const { controller, done, statuses } = setup(server);
    await waitUntil(() => statuses.some((s) => s.state === "connected"));
    controller.abort();
    await expect(done).resolves.toBeUndefined();
    expect(statuses.at(-1)?.state).toBe("stopped");
  });
});

describe("HostClient with tool channel (FR-MCP-01)", () => {
  it("sends an unanswered tool call again after the reconnect and passes the response on to the job", async () => {
    const runsDir = mkdtempSync(join(tmpdir(), "orca-client-relay-"));
    const agents = new AgentRelay({ runsDir, logger: silentLogger() });
    const messageId = randomUUID();
    const { mcpConfigPath: config } = await agents.open(JOB_ID, RUNNER_A);
    const socketPath = join(runsDir, RUNNER_A, config.split("/")[3] ?? "", AGENT_SOCKET_NAME);
    const received: string[] = [];
    const mcp = createConnection(socketPath);
    mcp.setEncoding("utf8");
    mcp.on("data", (chunk: string) => {
      received.push(...chunk.split("\n").filter((line) => line !== ""));
    });
    await new Promise<void>((resolve, reject) => {
      mcp.once("connect", resolve);
      mcp.once("error", reject);
    });
    const requestId = randomUUID();
    mcp.write(`${JSON.stringify({ requestId, call: { tool: "post_message", input: { text: "Hello" } } })}\n`);

    // The first server drops the connection after the request; the second answers it.
    const server = await FakeServer.start((ws, index) => {
      ws.on("message", (data: RawData) => {
        const message = parseWireMessage(HostToServerMessage, Buffer.isBuffer(data) ? data.toString("utf8") : "");
        if (message?.type === "hello") {
          send(ws, welcome);
        } else if (message?.type === "agentRequest" && index === 0) {
          ws.terminate();
        } else if (message?.type === "agentRequest") {
          send(ws, { type: "agentResponse", jobId: message.jobId, requestId: message.requestId, outcome: { ok: true, result: { tool: "post_message", messageId } } });
        }
      });
    });
    setup(server, undefined, undefined, agents);
    try {
      await waitUntil(() => received.length === 1);
      const requests = server.received.filter((message) => message.type === "agentRequest");
      expect(requests).toHaveLength(2);
      expect(requests[1]).toEqual(requests[0]);
      expect(requests[0]).toMatchObject({ type: "agentRequest", jobId: JOB_ID, requestId });
      expect(JSON.parse(received[0] ?? "null")).toEqual({ requestId, outcome: { ok: true, result: { tool: "post_message", messageId } } });
      expect(agents.pendingCount).toBe(0);
    } finally {
      mcp.destroy();
      await agents.close(JOB_ID);
      rmSync(runsDir, { recursive: true, force: true });
    }
  });
});
