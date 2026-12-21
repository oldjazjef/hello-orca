import { RunConnectorMessage, type ConnectorRunStatusMessage } from "@orca/protocol";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ConnectorExecutor, type ConnectorProcess, type ConnectorSpawn, redact } from "../src/connector-executor.js";
import { ENV_SECRETS } from "../src/connector-plan.js";
import { FakeDocker, silentLogger } from "./fakes.js";

const RUN = "0a1b2c3d-0000-4000-8000-000000000001";
const HOST = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const SECRET = "super-secret-token-value";

function message(overrides: Record<string, unknown> = {}): RunConnectorMessage {
  return RunConnectorMessage.parse({
    type: "runConnector",
    runId: RUN,
    projectId: "0a1b2c3d-0000-4000-8000-000000000002",
    sourceId: "0a1b2c3d-0000-4000-8000-000000000003",
    connector: { id: "jira", name: "Jira", version: "1.0.0", package: { origin: "builtin" } },
    mode: "sync",
    settings: { baseUrl: "https://acme.atlassian.net" },
    secrets: { apiToken: SECRET },
    pathKeys: [],
    cursor: null,
    limit: 50,
    network: { mode: "allowlist", allow: ["acme.atlassian.net"] },
    timeoutMs: 600_000,
    ...overrides,
  });
}

interface Call {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

const UploadBody = z.object({ documents: z.array(z.object({ externalId: z.string(), title: z.string() }).loose()) });
const FinishBody = z.record(z.string(), z.unknown());

class FakeServer {
  readonly calls: Call[] = [];
  /** Answers per call number; default 200 with `{accepted, stop:false}` for documents and 204 for finish. */
  documentStatus: () => number = () => 200;
  stop = false;
  readonly fetch: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(init?.headers ?? {})) {
      headers[key.toLowerCase()] = String(value);
    }
    const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : typeof init?.body === "string" ? init.body : "";
    this.calls.push({ url, headers, body });
    if (url.endsWith("/documents")) {
      const status = this.documentStatus();
      const documents = status === 200 ? UploadBody.parse(JSON.parse(body)).documents.length : 0;
      return Promise.resolve(new Response(status === 200 ? JSON.stringify({ accepted: documents, stop: this.stop }) : "no", { status }));
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  };

  uploads(): z.infer<typeof UploadBody>[] {
    return this.calls.filter((call) => call.url.endsWith("/documents")).map((call) => UploadBody.parse(JSON.parse(call.body)));
  }

  finishes(): Record<string, unknown>[] {
    return this.calls.filter((call) => call.url.endsWith("/finish")).map((call) => FinishBody.parse(JSON.parse(call.body)));
  }
}

/** A fake `docker run`: writes the given stdout lines, then exits with `exitCode`. */
function fakeSpawn(script: { stdout?: string[]; stderr?: string; exitCode?: number; hang?: boolean }): { spawn: ConnectorSpawn; runs: { args: readonly string[]; env: Readonly<Record<string, string>>; killed: boolean }[] } {
  const runs: { args: readonly string[]; env: Readonly<Record<string, string>>; killed: boolean }[] = [];
  const spawn: ConnectorSpawn = (args, env, output) => {
    const run = { args, env, killed: false };
    runs.push(run);
    let finish: (value: { exitCode: number }) => void = () => undefined;
    const finished = new Promise<{ exitCode: number }>((resolve) => {
      finish = resolve;
    });
    queueMicrotask(() => {
      for (const line of script.stdout ?? []) {
        output.onStdout(`${line}\n`);
      }
      if (script.stderr !== undefined) {
        output.onStderr(script.stderr);
      }
      if (script.hang !== true) {
        finish({ exitCode: script.exitCode ?? 0 });
      }
    });
    const process: ConnectorProcess = {
      finished,
      kill: () => {
        run.killed = true;
        finish({ exitCode: 143 });
      },
    };
    return process;
  };
  return { spawn, runs };
}

const line = (value: unknown): string => JSON.stringify(value);
const documentLine = (id: string, title = `Title ${id}`): string => line({ type: "document", document: { externalId: id, title, content: `Content of ${id}` } });
const doneLine = (cursor: string | null = "c1", seen = 2, complete = true): string => line({ type: "done", cursor, seen, complete });

async function execute(script: Parameters<typeof fakeSpawn>[0], overrides: Record<string, unknown> = {}, setup: (server: FakeServer) => void = () => undefined) {
  const server = new FakeServer();
  setup(server);
  const docker = new FakeDocker();
  const { spawn, runs } = fakeSpawn(script);
  const statuses: ConnectorRunStatusMessage[] = [];
  const executor = new ConnectorExecutor({ docker, image: "orca-runner", user: "1000:1000", roots: [], realpath: (path) => path, serverUrl: "https://orca.example.com", hostId: HOST, hostToken: "host-token-123", logger: silentLogger(), spawn, fetch: server.fetch, retryDelayMs: 1 });
  executor.run(message(overrides), (status) => statuses.push(status));
  await expect.poll(() => executor.busy, { timeout: 3000 }).toBe(0);
  return { server, docker, runs, statuses, executor };
}

describe("ConnectorExecutor", () => {
  it("uploads the documents with the host token and reports success with the cursor of the connector", async () => {
    const { server, runs, statuses, docker } = await execute({ stdout: [documentLine("A"), documentLine("B"), doneLine("c1", 2, true)] });
    expect(statuses).toEqual([{ type: "connectorRunStatus", runId: RUN, status: "running" }]);
    expect(server.uploads()).toHaveLength(1);
    expect(server.uploads()[0]?.documents.map((document) => document.externalId)).toEqual(["A", "B"]);
    const upload = server.calls[0];
    expect(upload?.url).toBe(`https://orca.example.com/api/host/connector-runs/${RUN}/documents`);
    expect(upload?.headers).toMatchObject({ "x-orca-host-id": HOST, authorization: "Bearer host-token-123", "content-type": "application/octet-stream", "x-orca-upload": "1" });
    expect(server.finishes()).toEqual([{ status: "succeeded", cursor: "c1", seen: 2, complete: true }]);
    expect(server.calls[server.calls.length - 1]?.headers["content-type"]).toBe("application/json");
    // The container never saw the host token; the secret only went in through the environment.
    expect(runs[0]?.args.join(" ")).not.toContain("host-token-123");
    expect(runs[0]?.args.join(" ")).not.toContain(SECRET);
    expect(Object.values(runs[0]?.env ?? {}).join(" ")).not.toContain("host-token-123");
    expect(runs[0]?.env[ENV_SECRETS]).toContain(SECRET);
    // Proxy and network are set up before and removed after the run; the container is removed.
    expect(docker.egressRemoved).toEqual([RUN]);
    expect(docker.removed).toContain(`orca-connector-${RUN}`);
    expect(docker.egress.size).toBe(0);
  });

  it("uploads in batches of 25 documents", async () => {
    const lines = Array.from({ length: 60 }, (_, index) => documentLine(String(index)));
    const { server } = await execute({ stdout: [...lines, doneLine("c", 60, false)] });
    expect(server.uploads().map((upload) => upload.documents.length)).toEqual([25, 25, 10]);
    expect(server.finishes()[0]).toMatchObject({ status: "succeeded", seen: 60, complete: false });
  });

  it("handles output that arrives in pieces and ignores lines that are not output of the connector", async () => {
    const server = new FakeServer();
    const docker = new FakeDocker();
    const spawn: ConnectorSpawn = (_args, _env, output) => {
      const text = `${documentLine("A")}\nnot json\n{"type":"unknown"}\n${doneLine("c", 1, true)}\n`;
      queueMicrotask(() => {
        for (let index = 0; index < text.length; index += 7) {
          output.onStdout(text.slice(index, index + 7));
        }
      });
      return { finished: new Promise((resolve) => setTimeout(() => { resolve({ exitCode: 0 }); }, 20)), kill: () => { return; } };
    };
    const executor = new ConnectorExecutor({ docker, image: "i", user: undefined, roots: [], realpath: (path) => path, serverUrl: "https://s.test", hostId: HOST, hostToken: "t", logger: silentLogger(), spawn, fetch: server.fetch, retryDelayMs: 1 });
    executor.run(message({ network: { mode: "none" } }), () => undefined);
    await expect.poll(() => executor.busy, { timeout: 3000 }).toBe(0);
    expect(server.uploads()[0]?.documents).toHaveLength(1);
    expect(server.finishes()).toEqual([{ status: "succeeded", cursor: "c", seen: 1, complete: true }]);
    expect(docker.egress.size).toBe(0);
  });

  it("reports an error line of the connector as a failure without secrets", async () => {
    const { server } = await execute({ stdout: [documentLine("A"), line({ type: "error", message: `Jira said no to ${SECRET}` })], exitCode: 1 });
    const [finish] = server.finishes();
    expect(finish).toMatchObject({ status: "failed" });
    expect(JSON.stringify(finish)).not.toContain(SECRET);
    expect(String(finish?.["error"])).toContain("Jira said no to [redacted]");
  });

  it("fails with the end of the log when the connector dies without a result", async () => {
    const { server } = await execute({ stdout: [], stderr: `boom ${SECRET}`, exitCode: 137 });
    expect(server.finishes()[0]).toMatchObject({ status: "failed", error: "The connector ended with exit code 137: boom [redacted]" });
    const silent = await execute({ stdout: [], exitCode: 2 });
    expect(silent.server.finishes()[0]).toMatchObject({ status: "failed", error: "The connector ended with exit code 2 without a result." });
  });

  it("does not count a clean exit without a done line as success", async () => {
    const { server } = await execute({ stdout: [documentLine("A")], exitCode: 0 });
    expect(server.finishes()[0]).toMatchObject({ status: "failed" });
  });

  it("stops the container when the server says stop and finishes without claiming completeness", async () => {
    const { server, runs } = await execute({ stdout: [documentLine("A"), documentLine("B")], hang: true }, {}, (fake) => {
      fake.stop = true;
    });
    expect(runs[0]?.killed).toBe(true);
    expect(server.finishes()).toEqual([{ status: "succeeded", seen: 2, complete: false }]);
  });

  it("retries an upload after a server error and fails the run when the server keeps refusing", async () => {
    let calls = 0;
    const retried = await execute({ stdout: [documentLine("A"), doneLine("c", 1, true)] }, {}, (fake) => {
      fake.documentStatus = () => {
        calls += 1;
        return calls < 3 ? 503 : 200;
      };
    });
    expect(retried.server.uploads()).toHaveLength(3);
    expect(retried.server.finishes()[0]).toMatchObject({ status: "succeeded" });

    const refused = await execute({ stdout: [documentLine("A"), doneLine("c", 1, true)] }, {}, (fake) => {
      fake.documentStatus = () => 403;
    });
    expect(refused.server.uploads()).toHaveLength(1);
    expect(refused.server.finishes()[0]).toMatchObject({ status: "failed" });
    expect(String(refused.server.finishes()[0]?.["error"])).toContain("refused");
  });

  it("does not upload in test mode and reports the title of the first document", async () => {
    const { server } = await execute({ stdout: [documentLine("A", "First page"), doneLine("c", 1, false)] }, { mode: "test", limit: 1 });
    expect(server.uploads()).toEqual([]);
    expect(server.finishes()).toEqual([{ status: "succeeded", cursor: "c", seen: 1, complete: false, sampleTitle: "First page" }]);
  });

  it("fails clearly when a folder is not allowed, without starting a container", async () => {
    const { server, runs, statuses } = await execute({ stdout: [] }, { settings: { vaultPath: "/etc" }, pathKeys: ["vaultPath"], network: { mode: "none" } });
    expect(runs).toEqual([]);
    expect(statuses[0]?.status).toBe("failed");
    expect(statuses[0]?.error).toContain("connectorRoots");
    expect(server.finishes()[0]).toMatchObject({ status: "failed" });
  });

  it("fails clearly when the allowlist network cannot be created, and cleans up", async () => {
    const server = new FakeServer();
    const docker = new FakeDocker();
    docker.egressError = "no network";
    const { spawn, runs } = fakeSpawn({ stdout: [] });
    const statuses: ConnectorRunStatusMessage[] = [];
    const executor = new ConnectorExecutor({ docker, image: "i", user: undefined, roots: [], realpath: (path) => path, serverUrl: "https://s.test", hostId: HOST, hostToken: "t", logger: silentLogger(), spawn, fetch: server.fetch, retryDelayMs: 1 });
    executor.run(message(), (status) => statuses.push(status));
    await expect.poll(() => executor.busy, { timeout: 3000 }).toBe(0);
    expect(runs).toEqual([]);
    expect(statuses[0]?.status).toBe("failed");
    expect(statuses[0]?.error).toContain("no network");
  });

  it("stops a run that exceeds its time limit", async () => {
    vi.useFakeTimers();
    try {
      const server = new FakeServer();
      const docker = new FakeDocker();
      const { spawn, runs } = fakeSpawn({ stdout: [], hang: true });
      const executor = new ConnectorExecutor({ docker, image: "i", user: undefined, roots: [], realpath: (path) => path, serverUrl: "https://s.test", hostId: HOST, hostToken: "t", logger: silentLogger(), spawn, fetch: server.fetch, retryDelayMs: 1 });
      executor.run(message({ network: { mode: "none" }, timeoutMs: 10_000 }), () => undefined);
      await vi.advanceTimersByTimeAsync(10_001);
      await vi.advanceTimersByTimeAsync(100);
      expect(runs[0]?.killed).toBe(true);
      expect(server.finishes()[0]?.["status"]).toBe("failed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels a running connector", async () => {
    const server = new FakeServer();
    const docker = new FakeDocker();
    const { spawn, runs } = fakeSpawn({ stdout: [], hang: true });
    const executor = new ConnectorExecutor({ docker, image: "i", user: undefined, roots: [], realpath: (path) => path, serverUrl: "https://s.test", hostId: HOST, hostToken: "t", logger: silentLogger(), spawn, fetch: server.fetch, retryDelayMs: 1 });
    executor.run(message({ network: { mode: "none" } }), () => undefined);
    await expect.poll(() => runs.length, { timeout: 2000 }).toBe(1);
    await executor.cancel(RUN);
    await expect.poll(() => executor.busy, { timeout: 3000 }).toBe(0);
    expect(runs[0]?.killed).toBe(true);
    expect(server.finishes()).toEqual([{ status: "cancelled", error: "Cancelled." }]);
    expect(docker.removed).toContain(`orca-connector-${RUN}`);
  });

  it("runs only a few connectors at the same time", async () => {
    const server = new FakeServer();
    const docker = new FakeDocker();
    const { spawn, runs } = fakeSpawn({ stdout: [], hang: true });
    const executor = new ConnectorExecutor({ docker, image: "i", user: undefined, roots: [], realpath: (path) => path, serverUrl: "https://s.test", hostId: HOST, hostToken: "t", logger: silentLogger(), spawn, fetch: server.fetch, retryDelayMs: 1, maxConcurrent: 1 });
    const ids = ["0a1b2c3d-0000-4000-8000-0000000000a1", "0a1b2c3d-0000-4000-8000-0000000000a2"];
    for (const id of ids) {
      executor.run(message({ runId: id, network: { mode: "none" } }), () => undefined);
    }
    await expect.poll(() => runs.length, { timeout: 2000 }).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runs).toHaveLength(1);
    await executor.cancel(ids[0] ?? "");
    await expect.poll(() => runs.length, { timeout: 2000 }).toBe(2);
    await executor.cancel(ids[1] ?? "");
    await expect.poll(() => executor.busy, { timeout: 3000 }).toBe(0);
  });

  it("redacts secret values of four characters or more", () => {
    expect(redact("a=abcd1234 b=xy", { one: "abcd1234", two: "xy" })).toBe("a=[redacted] b=xy");
  });
});
