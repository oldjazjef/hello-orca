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

/** Eine Verbindung zum Socket eines Jobs, wie sie der MCP-Server aufbaut: JSON-Zeilen hin und her. */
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

  /** Wartet auf die nächste Antwortzeile und liefert sie geparst. */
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
      throw new Error("Zeitüberschreitung");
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

  /** Socket-Pfad auf dem Host, aus der Konfiguration im Container abgeleitet. */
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

  describe("Lebenszyklus des Sockets", () => {
    it("legt Socket und MCP-Konfiguration an und entfernt beides beim Schliessen", async () => {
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

    it("öffnet denselben Job nur einmal und ein unbekannter Job ist beim Schliessen kein Fehler", async () => {
      const first = await relay.open(JOB_ID, RUNNER);
      const second = await relay.open(JOB_ID, RUNNER);
      expect(second).toEqual(first);
      await relay.close(OTHER_JOB);
      await expect(relay.close(JOB_ID)).resolves.toBeUndefined();
    });

    it("liefert die Mounts des Runners (Job-Ordner und Ablage) und legt die Ordner an", () => {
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

  describe("Ablage", () => {
    it("führt Werkzeuge der Ablage selbst aus und schickt sie nicht an den Server", async () => {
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

    it("meldet einen Fehler, wenn der Host keine Ablage hat", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "read_file", input: { path: "a.txt" } } });
      const response = await client.nextResponse();
      expect(response?.outcome).toEqual({ ok: false, error: "Die Ablage ist auf diesem Host nicht verfügbar." });
      expect(sent).toHaveLength(0);
    });
  });

  describe("Weiterleitung", () => {
    it("leitet einen Werkzeugaufruf als agentRequest mit der Job-ID des Sockets weiter", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: callPostMessage("Hallo Team") });
      await waitUntil(() => sent.length === 1);
      expect(sent[0]).toEqual({ type: "agentRequest", jobId: JOB_ID, requestId: REQUEST, call: callPostMessage("Hallo Team") });
      expect(relay.pendingCount).toBe(1);
    });

    it("reicht die Antwort des Servers an die wartende Verbindung weiter und merkt sie sich nicht mehr", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: callPostMessage("Hallo") });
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
      // Eine doppelte Antwort ist wirkungslos.
      relay.deliver(response);
      expect(client.lines).toEqual([]);
    });

    it("ignoriert Antworten zu unbekannten Anfragen und zu anderen Jobs", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: callPostMessage("Hallo") });
      await waitUntil(() => sent.length === 1);
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST_TWO, outcome: { ok: false, error: "x" } });
      relay.deliver({ type: "agentResponse", jobId: OTHER_JOB, requestId: REQUEST, outcome: { ok: false, error: "x" } });
      expect(relay.pendingCount).toBe(1);
      expect(client.lines).toEqual([]);
    });

    it("trennt eine Verbindung, die keine gültige Zeile schickt, ohne etwas weiterzuleiten", async () => {
      const { client } = await connectJob(JOB_ID);
      client.socket.write("das ist kein JSON\n");
      await waitUntil(() => client.closed);
      expect(sent).toEqual([]);
    });

    it("erkennt eine wiederholte Anfrage derselben Verbindung und fragt den Server nicht erneut", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: callPostMessage("Hallo") });
      client.send({ requestId: REQUEST, call: callPostMessage("Hallo") });
      await waitUntil(() => sent.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sent).toHaveLength(1);
    });
  });

  describe("Isolation je Job", () => {
    it("ordnet jede Anfrage dem Job zu, dessen Socket sie kam (der Container kann die Job-ID nicht wählen)", async () => {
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

    it("liefert eine Antwort nur an den Job, zu dem die Anfrage gehört", async () => {
      const first = await connectJob(JOB_ID);
      const second = await connectJob(OTHER_JOB, OTHER_RUNNER);
      first.client.send({ requestId: REQUEST, call: callPostMessage("A") });
      await waitUntil(() => sent.length === 1);
      // Der Server antwortet mit der Job-ID von B auf eine Anfrage von A: wird verworfen.
      relay.deliver({ type: "agentResponse", jobId: OTHER_JOB, requestId: REQUEST, outcome: { ok: false, error: "fremd" } });
      expect(first.client.lines).toEqual([]);
      expect(second.client.lines).toEqual([]);
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST, outcome: { ok: false, error: "eigen" } });
      expect(await first.client.nextResponse()).toEqual({ requestId: REQUEST, outcome: { ok: false, error: "eigen" } });
    });

    it("hat je Job einen eigenen Ordner und Socket", async () => {
      const { mcpConfigPath: first } = await relay.open(JOB_ID, RUNNER);
      const { mcpConfigPath: second } = await relay.open(OTHER_JOB, RUNNER);
      expect(hostSocketOf(RUNNER, first)).not.toBe(hostSocketOf(RUNNER, second));
      expect(existsSync(hostSocketOf(RUNNER, first))).toBe(true);
      expect(existsSync(hostSocketOf(RUNNER, second))).toBe(true);
    });
  });

  describe("Wiederholung nach einem Reconnect", () => {
    it("sendet offene Anfragen nach dem Verbinden erneut, bis eine Antwort kommt", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "ask_human", input: { question: "Welche Datei?" } } });
      await waitUntil(() => sent.length === 1);

      // Der Host verliert die Verbindung zum Server und verbindet sich neu: alles Offene geht noch einmal raus.
      expect(relay.resend()).toBe(1);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(sent[0]);

      // Nach der Antwort gehört die Anfrage nicht mehr zu den offenen.
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST, outcome: { ok: true, result: { tool: "ask_human", messageId: randomUUID(), answer: "a.ts", author: "Ada" } } });
      expect(relay.resend()).toBe(0);
      expect(await client.nextResponse()).toMatchObject({ requestId: REQUEST, outcome: { ok: true } });
    });

    it("liefert eine Antwort, die während der Unterbrechung kam, an die noch offene Verbindung", async () => {
      const { client } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "ask_human", input: { question: "Ja oder nein?" } } });
      await waitUntil(() => sent.length === 1);
      // Die Antwort kommt erst nach dem Reconnect, weil der Server sie gespeichert hat.
      relay.deliver({ type: "agentResponse", jobId: JOB_ID, requestId: REQUEST, outcome: { ok: false, error: "Job beendet." } });
      expect(await client.nextResponse()).toEqual({ requestId: REQUEST, outcome: { ok: false, error: "Job beendet." } });
    });
  });

  describe("Aufräumen", () => {
    it("verwirft die offenen Anfragen eines Jobs und trennt seine Verbindungen beim Schliessen", async () => {
      const { client, socket } = await connectJob(JOB_ID);
      client.send({ requestId: REQUEST, call: { tool: "ask_human", input: { question: "Frage?" } } });
      await waitUntil(() => sent.length === 1);
      await relay.close(JOB_ID);
      await waitUntil(() => client.closed);
      expect(relay.pendingCount).toBe(0);
      expect(relay.resend()).toBe(0);
      expect(existsSync(socket)).toBe(false);
    });

    it("lässt die Anfragen anderer Jobs beim Schliessen eines Jobs unberührt", async () => {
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
