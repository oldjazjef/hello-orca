import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  type AgentRequestMessage,
  type AgentResponseMessage,
  type AgentToolCall,
  AgentSocketResponse,
  parseWireMessage,
} from "@orca/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_SOCKET_NAME, AgentRelay, CONTAINER_JOBS_DIR, MCP_CONFIG_NAME } from "../src/agent-relay.js";
import { silentLogger } from "./fakes.js";
import { JOB_ID } from "./fakes-job.js";

const RUNNER = "0b7a4f5e-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
const OTHER_JOB = "7d2c9e10-3f4a-4b5c-9d6e-1f2a3b4c5d6e";
const OTHER_RUNNER = "1e3b5f70-4a5b-4c6d-8e7f-2a3b4c5d6e7f";
const REQUEST = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const REQUEST_TWO = "9b2d6e1a-7c3f-4a8b-9e0d-1f2a3b4c5d6e";

/** A connection to a job's socket as the MCP server establishes it: JSON lines back and forth. */
class Client {
  readonly lines: string[] = [];
  private buffer = "";
  private readonly waiters: (() => void)[] = [];
  readonly socket: Socket;
  closed = false;

  constructor(path: string) {
    this.socket = createConnection(path);
    this.socket.setEncoding("utf8");
    this.socket.on("data", (chunk: string) => {
      this.buffer += chunk;
      let newline = this.buffer.indexOf("\n");
      while (newline !== -1) {
        this.lines.push(this.buffer.slice(0, newline));
        this.buffer = this.buffer.slice(newline + 1);
        newline = this.buffer.indexOf("\n");
      }
      this.waiters.splice(0).forEach((wake) => {
        wake();
      });
    });
    this.socket.on("close", () => {
      this.closed = true;
      this.waiters.splice(0).forEach((wake) => {
        wake();
      });
    });
    this.socket.on("error", () => undefined);
  }

  ready(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.once("connect", resolve);
      this.socket.once("error", reject);
    });
  }

  send(value: unknown): void {
    this.socket.write(`${JSON.stringify(value)}\n`);
  }

  /** Waits for the next response line and returns it parsed. */
  async nextResponse(): Promise<AgentSocketResponse | undefined> {
    await waitUntil(() => this.lines.length > 0 || this.closed);
    const line = this.lines.shift();
    return line === undefined ? undefined : parseWireMessage(AgentSocketResponse, line);
  }

  close(): void {
    this.socket.destroy();
  }
}

async function waitUntil(condition: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("Timeout");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function callPostMessage(text: string): AgentToolCall {
  return { tool: "post_message", input: { text } };
}

describe("AgentRelay", () => {
  let runsDir: string;
  let sent: AgentRequestMessage[];
  let relay: AgentRelay;
  const clients: Client[] = [];

  beforeEach(() => {
    runsDir = mkdtempSync(join(tmpdir(), "orca-relay-"));
    sent = [];
    relay = new AgentRelay({ runsDir, logger: silentLogger() });
    relay.attach((message) => {
      sent.push(message);
    });
  });

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      client.close();
    }
    await relay.close(JOB_ID);
    await relay.close(OTHER_JOB);
    rmSync(runsDir, { recursive: true, force: true });
  });

  /** Socket path on the host, derived from the configuration in the container. */
  function hostSocketOf(runnerId: string, containerConfig: string): string {
    const token = containerConfig.slice(CONTAINER_JOBS_DIR.length + 1).split("/")[0] ?? "";
    return join(runsDir, runnerId, token, AGENT_SOCKET_NAME);
  }

  async function connectJob(jobId: string, runnerId: string = RUNNER): Promise<{ config: string; client: Client; socket: string }> {
    const { mcpConfigPath: config } = await relay.open(jobId, runnerId);
    const socket = hostSocketOf(runnerId, config);
    const client = new Client(socket);
    clients.push(client);
    await client.ready();
    return { config, client, socket };
  }

  describe("Lifecycle of the socket", () => {
    it("creates socket and MCP configuration and removes both on closing", async () => {
      const { mcpConfigPath: config } = await relay.open(JOB_ID, RUNNER);
      const token = config.split("/")[3] ?? "";
      const dir = join(runsDir, RUNNER, token);
      expect(config).toBe(`${CONTAINER_JOBS_DIR}/${token}/${MCP_CONFIG_NAME}`);
      expect(existsSync(join(dir, AGENT_SOCKET_NAME))).toBe(true);
      const mcp: unknown = JSON.parse(readFileSync(join(dir, MCP_CONFIG_NAME), "utf8"));
      expect(mcp).toEqual({
        mcpServers: { orca: { command: "node", args: ["/opt/orca/runner-mcp/dist/index.js"], env: { ORCA_MCP_SOCKET: `${CONTAINER_JOBS_DIR}/${token}/${AGENT_SOCKET_NAME}`, ORCA_MCP_FILES_DIR: "/orca/files" } } },
      });

      await relay.close(JOB_ID);
      expect(existsSync(dir)).toBe(false);
    });

    it("opens the same job only once and an unknown job is no error on closing", async () => {
      const first = await relay.open(JOB_ID, RUNNER);
      const second = await relay.open(JOB_ID, RUNNER);
      expect(second).toEqual(first);
      await relay.close(OTHER_JOB);
      await expect(relay.close(JOB_ID)).resolves.toBeUndefined();
    });

    it("returns the runner's mounts (job folder and Files) and creates the folders", () => {
      const mounts = relay.mountsFor(RUNNER);
      expect(mounts).toEqual([
        { hostPath: join(runsDir, RUNNER), containerPath: CONTAINER_JOBS_DIR, readOnly: false },
        { hostPath: join(runsDir, `${RUNNER}.files`), containerPath: "/orca/files", readOnly: false },
      ]);
      for (const mount of mounts) {
        expect(existsSync(mount.hostPath)).toBe(true);
      }
      relay.removeRunner(RUNNER);
      for (const mount of mounts) {
        expect(existsSync(mount.hostPath)).toBe(false);
      }
    });
  });

  describe("Files", () => {
    it("executes Files tools itself and does not send them to the server", async () => {
      const calls: { jobId: string; stagingDir: string; tool: string }[] = [];
      relay = new AgentRelay({
        runsDir,
        logger: silentLogger(),
        files: {
          handle: (jobId, stagingDir, call) => {
            calls.push({ jobId, stagingDir, tool: call.tool });
            return Promise.resolve({ ok: true, result: { tool: "list_files", files: [] } });
          },
        },
      });
      relay.attach((message) => {
        sent.push(message);
      });
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "list_files", input: {} } });
      const response = await client.nextResponse();
      expect(response).toEqual({ requestId: REQUEST, outcome: { ok: true, result: { tool: "list_files", files: [] } } });
      expect(calls).toEqual([{ jobId: JOB_ID, stagingDir: join(runsDir, `${RUNNER}.files`), tool: "list_files" }]);
      expect(sent).toHaveLength(0);
    });

    it("reports an error if the host has no Files", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "read_file", input: { path: "a.txt" } } });
      const response = await client.nextResponse();
      expect(response?.outcome).toEqual({ ok: false, error: "Files is not available on this host." });
      expect(sent).toHaveLength(0);
    });
  });

  describe("Forwarding", () => {
    it("forwards a tool call as agentRequest with the job ID of the socket", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: callPostMessage("Hello team") });
      await waitUntil(() => sent.length === 1);
      expect(sent[0]).toEqual({ type: "agentRequest", jobId: JOB_ID, requestId: REQUEST, call: callPostMessage("Hello team") });
      expect(relay.pendingCount).toBe(1);
    });

    it("passes the server's response on to the waiting connection and no longer remembers it", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: callPostMessage("Hello") });
      await waitUntil(() => sent.length === 1);
      const response: AgentResponseMessage = {
        type: "agentResponse",
        jobId: JOB_ID,
        requestId: REQUEST,
        outcome: { ok: true, result: { tool: "post_message", messageId: randomUUID() } },
      };
      relay.deliver(response);
      const line = await client.nextResponse();
      expect(line).toEqual({ requestId: REQUEST, outcome: response.outcome });
      expect(relay.pendingCount).toBe(0);
      // A duplicate response has no effect.
      relay.deliver(response);
      expect(client.lines).toEqual([]);
    });

    it("counts the time a question waits for a human (the job's time limit pauses meanwhile), not other tools", async () => {
      let now = 1_000;
      relay = new AgentRelay({ runsDir, logger: silentLogger() }, () => now);
      relay.attach((message) => {
        sent.push(message);
      });
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST_TWO, call: callPostMessage("Hello") });
      client.send({ requestId: REQUEST, call: { tool: "ask_human", input: { question: "Which colour?" } } });
      await waitUntil(() => sent.length === 2);
      now += 60_000;
      expect(relay.humanWaitMs(JOB_ID)).toBe(60_000);
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST, outcome: { ok: true, result: { tool: "ask_human", messageId: randomUUID(), answer: "Red", author: "Eme", choice: null } } });
      now += 30_000;
      expect(relay.humanWaitMs(JOB_ID)).toBe(60_000);
      expect(relay.humanWaitMs(OTHER_JOB)).toBe(0);
    });

    it("hands the answer to the job if the agent has stopped waiting for its question", async () => {
      const { client } = await connectJob(JOB_ID);
      const signal = new AbortController().signal;
      client.send({ requestId: REQUEST_TWO, call: callPostMessage("Hello") });
      await waitUntil(() => sent.length === 1);
      expect(await relay.lateAnswer(JOB_ID, signal)).toBeUndefined();
      client.send({ requestId: REQUEST, call: { tool: "ask_human", input: { question: "Which colour?" } } });
      await waitUntil(() => sent.length === 2);
      client.socket.destroy();
      const answer = relay.lateAnswer(JOB_ID, signal);
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST, outcome: { ok: true, result: { tool: "ask_human", messageId: randomUUID(), answer: "Red", author: "Eme", choice: null } } });
      expect(await answer).toBe("Answer from Eme:\nRed");
      expect(await relay.lateAnswer(JOB_ID, signal)).toBeUndefined();
    });

    it("stops waiting for a late answer when the job is aborted", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "ask_human", input: { question: "Which colour?" } } });
      await waitUntil(() => sent.length === 1);
      const controller = new AbortController();
      const answer = relay.lateAnswer(JOB_ID, controller.signal);
      controller.abort();
      expect(await answer).toBeUndefined();
    });

    it("ignores responses to unknown requests and to other jobs", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: callPostMessage("Hello") });
      await waitUntil(() => sent.length === 1);
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST_TWO, outcome: { ok: false, error: "x" } });
      relay.deliver({ type: "agentResponse", jobId: OTHER_JOB, requestId: REQUEST, outcome: { ok: false, error: "x" } });
      expect(relay.pendingCount).toBe(1);
      expect(client.lines).toEqual([]);
    });

    it("closes a connection that sends no valid line, without forwarding anything", async () => {
      const { client } = await connectJob(JOB_ID);
      client.socket.write("this is not JSON\n");
      await waitUntil(() => client.closed);
      expect(sent).toEqual([]);
    });

    it("recognizes a repeated request of the same connection and does not ask the server again", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: callPostMessage("Hello") });
      client.send({ requestId: REQUEST, call: callPostMessage("Hello") });
      await waitUntil(() => sent.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent).toHaveLength(1);
    });
  });

  describe("Isolation je Job", () => {
    it("assigns every request to the job whose socket it came from (the container cannot choose the job ID)", async () => {
      const first = await connectJob(JOB_ID);
      const second = await connectJob(OTHER_JOB, OTHER_RUNNER);
      first.client.send({ requestId: REQUEST, call: callPostMessage("von A") });
      second.client.send({ requestId: REQUEST_TWO, call: callPostMessage("von B") });
      await waitUntil(() => sent.length === 2);
      expect(sent.map((message) => [message.jobId, message.requestId])).toEqual([
        [JOB_ID, REQUEST],
        [OTHER_JOB, REQUEST_TWO],
      ]);
    });

    it("delivers a response only to the job the request belongs to", async () => {
      const first = await connectJob(JOB_ID);
      const second = await connectJob(OTHER_JOB, OTHER_RUNNER);
      first.client.send({ requestId: REQUEST, call: callPostMessage("A") });
      await waitUntil(() => sent.length === 1);
      // The server responds with B's job ID to a request from A: it is discarded.
      relay.deliver({ type: "agentResponse", jobId: OTHER_JOB, requestId: REQUEST, outcome: { ok: false, error: "foreign" } });
      expect(first.client.lines).toEqual([]);
      expect(second.client.lines).toEqual([]);
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST, outcome: { ok: false, error: "own" } });
      expect(await first.client.nextResponse()).toEqual({ requestId: REQUEST, outcome: { ok: false, error: "own" } });
    });

    it("has its own folder and socket per job", async () => {
      const { mcpConfigPath: first } = await relay.open(JOB_ID, RUNNER);
      const { mcpConfigPath: second } = await relay.open(OTHER_JOB, RUNNER);
      expect(hostSocketOf(RUNNER, first)).not.toBe(hostSocketOf(RUNNER, second));
      expect(existsSync(hostSocketOf(RUNNER, first))).toBe(true);
      expect(existsSync(hostSocketOf(RUNNER, second))).toBe(true);
    });
  });

  describe("Repetition after a reconnect", () => {
    it("sends open requests again after connecting until a response arrives", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "ask_human", input: { question: "Which file?" } } });
      await waitUntil(() => sent.length === 1);

      // The host loses the connection to the server and reconnects: everything open goes out once more.
      expect(relay.resend()).toBe(1);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(sent[0]);

      // After the response the request is no longer among the open ones.
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST, outcome: { ok: true, result: { tool: "ask_human", messageId: randomUUID(), answer: "a.ts", author: "Ada" } } });
      expect(relay.resend()).toBe(0);
      expect(await client.nextResponse()).toMatchObject({ requestId: REQUEST, outcome: { ok: true } });
    });

    it("delivers a response that arrived during the interruption to the still open connection", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "ask_human", input: { question: "Yes or no?" } } });
      await waitUntil(() => sent.length === 1);
      // The response only comes after the reconnect because the server stored it.
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST, outcome: { ok: false, error: "Job ended." } });
      expect(await client.nextResponse()).toEqual({ requestId: REQUEST, outcome: { ok: false, error: "Job ended." } });
    });
  });

  describe("Cleanup", () => {
    it("discards a job's open requests and closes its connections on closing", async () => {
      const { client, socket } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "ask_human", input: { question: "Question?" } } });
      await waitUntil(() => sent.length === 1);
      await relay.close(JOB_ID);
      await waitUntil(() => client.closed);
      expect(relay.pendingCount).toBe(0);
      expect(relay.resend()).toBe(0);
      expect(existsSync(socket)).toBe(false);
    });

    it("leaves other jobs' requests untouched on closing a job", async () => {
      const first = await connectJob(JOB_ID);
      const second = await connectJob(OTHER_JOB, OTHER_RUNNER);
      first.client.send({ requestId: REQUEST, call: callPostMessage("A") });
      second.client.send({ requestId: REQUEST_TWO, call: callPostMessage("B") });
      await waitUntil(() => sent.length === 2);
      await relay.close(JOB_ID);
      expect(relay.pendingCount).toBe(1);
      relay.deliver({ type: "agentResponse", jobId: OTHER_JOB, requestId: REQUEST_TWO, outcome: { ok: false, error: "x" } });
      expect(await second.client.nextResponse()).toMatchObject({ requestId: REQUEST_TWO });
    });

  });
});
