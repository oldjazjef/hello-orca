import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import {
  CONNECTOR_DOCUMENT_BATCH_BYTES_MAX,
  type ConnectorDocument,
  ConnectorDocumentBatchResponse,
  ConnectorOutputLine,
  CONNECTOR_RUN_PATH,
  type ConnectorRunFinishInput,
  type ConnectorRunStatusMessage,
  HOST_ID_HEADER,
  type RunConnectorMessage,
  UPLOAD_HEADER,
} from "@orca/protocol";
import { type ConnectorPlanOptions, planConnectorRun } from "./connector-plan.js";
import type { DockerAdapter } from "./docker.js";
import { errorText } from "./errors.js";
import type { Logger } from "./runner-manager.js";

// Runs connectors for the server: starts the container (see `connector-plan.ts`), reads the documents the connector writes to standard
// output (one JSON line each), uploads them to the server over HTTP with the host token (the container never sees the token and
// never talks to the server) and reports the end of the run. The WebSocket carries only the start and the status.

/** A running `docker run`; standard output arrives in pieces of text. */
export interface ConnectorProcess {
  readonly finished: Promise<{ readonly exitCode: number }>;
  kill(): void;
}

/** Starts `docker` with the arguments and the extra environment (merged into the process environment). Replaceable for tests. */
export type ConnectorSpawn = (args: readonly string[], env: Readonly<Record<string, string>>, output: { readonly onStdout: (text: string) => void; readonly onStderr: (text: string) => void }) => ConnectorProcess;

export const spawnConnectorProcess: ConnectorSpawn = (args, env, output) => {
  const child = spawn("docker", [...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  const out = new StringDecoder("utf8");
  const err = new StringDecoder("utf8");
  child.stdout.on("data", (chunk: Buffer) => {
    output.onStdout(out.write(chunk));
  });
  child.stderr.on("data", (chunk: Buffer) => {
    output.onStderr(err.write(chunk));
  });
  const finished = new Promise<{ exitCode: number }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({ exitCode: code ?? (signal === null ? 1 : 128) });
    });
  });
  return {
    finished,
    kill: () => {
      child.kill("SIGTERM");
    },
  };
};

export interface ConnectorExecutorOptions extends ConnectorPlanOptions {
  readonly docker: DockerAdapter;
  readonly serverUrl: string;
  readonly hostId: string;
  readonly hostToken: string;
  readonly logger: Logger;
  readonly spawn?: ConnectorSpawn;
  readonly fetch?: typeof fetch;
  /** Runs at the same time at most (the others wait). */
  readonly maxConcurrent?: number;
  /** Pause between upload attempts; replaceable for tests. */
  readonly retryDelayMs?: number;
}

/** Documents per upload and the largest piece of a batch in bytes (the server accepts `CONNECTOR_DOCUMENT_BATCH_BYTES_MAX`). */
const BATCH_DOCUMENTS = 25;
const FLUSH_INTERVAL_MS = 500;
const BATCH_BYTES = Math.floor(CONNECTOR_DOCUMENT_BATCH_BYTES_MAX / 2);
/** A single output line (one document) larger than this ends the run. */
const LINE_MAX = 4 * 1024 * 1024;
const STDERR_TAIL = 2000;
const UPLOAD_ATTEMPTS = 4;
const FINISH_ATTEMPTS = 8;

type Sender = (message: ConnectorRunStatusMessage) => void;

interface ActiveRun {
  cancelled: boolean;
  timedOut: boolean;
  process: ConnectorProcess | undefined;
}

/** Replaces secret values in text before it is reported. */
export function redact(text: string, secrets: Readonly<Record<string, string>>): string {
  let result = text;
  for (const value of Object.values(secrets)) {
    if (value.length >= 4) {
      result = result.split(value).join("[redacted]");
    }
  }
  return result;
}

/**
 * Executes `runConnector`: `run` returns as soon as the run is accepted; the work goes on in the background and reports back through
 * `send` (status over the WebSocket) and HTTP (documents and the end). Without a free slot a run waits.
 */
export class ConnectorExecutor {
  private readonly active = new Map<string, ActiveRun>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: ConnectorSpawn;

  constructor(private readonly options: ConnectorExecutorOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.spawnImpl = options.spawn ?? spawnConnectorProcess;
  }

  /** Number of runs that are active or waiting (for tests and the status). */
  get busy(): number {
    return this.active.size;
  }

  run(message: RunConnectorMessage, send: Sender): void {
    if (this.active.has(message.runId)) {
      return;
    }
    const state: ActiveRun = { cancelled: false, timedOut: false, process: undefined };
    this.active.set(message.runId, state);
    void this.slot().then(async () => {
      try {
        await this.execute(message, state, send);
      } catch (error: unknown) {
        this.options.logger.error(`Connector run ${message.runId} failed: ${errorText(error)}`);
        await this.finish(message, { status: "failed", error: redact(errorText(error), message.secrets).slice(0, 2000) }).catch(() => undefined);
      } finally {
        this.active.delete(message.runId);
        this.release();
      }
    });
  }

  /** The server cancelled the run: the container is stopped, the run ends as cancelled. */
  async cancel(runId: string): Promise<void> {
    const state = this.active.get(runId);
    if (state === undefined) {
      return;
    }
    state.cancelled = true;
    state.process?.kill();
    await this.options.docker.stopAndRemove(`orca-connector-${runId}`).catch(() => undefined);
  }

  private slot(): Promise<void> {
    if (this.running < (this.options.maxConcurrent ?? 3)) {
      this.running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.waiting.push(() => {
        this.running += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.running -= 1;
    this.waiting.shift()?.();
  }

  private async execute(message: RunConnectorMessage, state: ActiveRun, send: Sender): Promise<void> {
    const { logger, docker } = this.options;
    if (state.cancelled) {
      await this.finish(message, { status: "cancelled", error: "Cancelled." });
      return;
    }
    const planned = planConnectorRun(message, this.options);
    if (!planned.ok) {
      await this.finish(message, { status: "failed", error: planned.error });
      send({ type: "connectorRunStatus", runId: message.runId, status: "failed", error: planned.error });
      return;
    }
    const plan = planned.plan;
    if (plan.egress !== undefined) {
      try {
        await docker.startEgress({ runnerId: message.runId, image: this.options.image, allow: plan.egress.allow });
      } catch (error: unknown) {
        const reason = `The network for the connector could not be set up: ${errorText(error)}`;
        await this.finish(message, { status: "failed", error: reason });
        send({ type: "connectorRunStatus", runId: message.runId, status: "failed", error: reason });
        return;
      }
    }
    logger.info(`Connector ${message.connector.id} (${message.mode}) runs as ${plan.containerName}.`);
    try {
      await this.drive(message, state, plan.args, plan.env, send);
    } finally {
      await docker.stopAndRemove(plan.containerName).catch(() => undefined);
      if (plan.egress !== undefined) {
        await docker.removeEgress(message.runId).catch((error: unknown) => {
          logger.warn(`Network of connector run ${message.runId} not removed: ${errorText(error)}`);
        });
      }
    }
  }

  private async drive(message: RunConnectorMessage, state: ActiveRun, args: readonly string[], env: Readonly<Record<string, string>>, send: Sender): Promise<void> {
    const test = message.mode === "test";
    let buffer = "";
    let stderr = "";
    let batch: ConnectorDocument[] = [];
    let batchBytes = 0;
    let uploads: Promise<void> = Promise.resolve();
    const flags: { stopped: boolean } = { stopped: false };
    let failure: string | undefined;
    let sampleTitle: string | undefined;
    let done: { cursor: string | null; seen: number; complete: boolean } | undefined;
    let errorLine: string | undefined;
    let seen = 0;

    const fail = (reason: string): void => {
      failure ??= reason;
      state.process?.kill();
    };
    const flush = (): void => {
      if (batch.length === 0) {
        return;
      }
      const documents = batch;
      batch = [];
      batchBytes = 0;
      uploads = uploads.then(async () => {
        if (flags.stopped || failure !== undefined) {
          return;
        }
        try {
          const answer = await this.upload(message.runId, documents);
          if (answer.stop) {
            flags.stopped = true;
            state.process?.kill();
          }
        } catch (error: unknown) {
          fail(`Uploading documents failed: ${errorText(error)}`);
        }
      });
    };
    const handleLine = (line: string): void => {
      if (line.trim() === "") {
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(line);
      } catch {
        return;
      }
      const parsed = ConnectorOutputLine.safeParse(json);
      if (!parsed.success) {
        return;
      }
      const output = parsed.data;
      switch (output.type) {
        case "document": {
          seen += 1;
          if (test) {
            sampleTitle ??= output.document.title;
            return;
          }
          if (flags.stopped) {
            return;
          }
          batch.push(output.document);
          batchBytes += line.length;
          if (batch.length >= BATCH_DOCUMENTS || batchBytes >= BATCH_BYTES) {
            flush();
          }
          return;
        }
        case "done":
          flush();
          done = { cursor: output.cursor, seen: output.seen, complete: output.complete };
          return;
        case "error":
          errorLine = output.message;
          return;
      }
    };

    const child = this.spawnImpl(args, env, {
      onStdout: (text) => {
        buffer += text;
        for (;;) {
          const newline = buffer.indexOf("\n");
          if (newline === -1) {
            break;
          }
          handleLine(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
        }
        if (buffer.length > LINE_MAX) {
          buffer = "";
          fail("A document is too large to hand over.");
        }
      },
      onStderr: (text) => {
        stderr = (stderr + text).slice(-STDERR_TAIL);
      },
    });
    state.process = child;
    send({ type: "connectorRunStatus", runId: message.runId, status: "running" });
    const timer = setTimeout(() => {
      state.timedOut = true;
      child.kill();
      void this.options.docker.stopAndRemove(`orca-connector-${message.runId}`).catch(() => undefined);
    }, message.timeoutMs);
    // Small batches go out regularly so the server can stop a long run (document limit) early.
    const flusher = setInterval(flush, FLUSH_INTERVAL_MS);
    let exitCode: number;
    try {
      exitCode = (await child.finished).exitCode;
    } catch (error: unknown) {
      exitCode = 1;
      failure ??= `docker could not be started: ${errorText(error)}`;
    } finally {
      clearTimeout(timer);
      clearInterval(flusher);
    }
    if (buffer !== "") {
      handleLine(buffer);
    }
    flush();
    await uploads;

    const secrets = message.secrets;
    if (state.cancelled) {
      await this.finish(message, { status: "cancelled", error: "Cancelled." });
    } else if (state.timedOut) {
      await this.finish(message, { status: "failed", error: "The connector ran too long and was stopped." });
    } else if (flags.stopped) {
      // The server has all it wants (document limit): the run counts as done, without a cursor from the connector.
      await this.finish(message, { status: "succeeded", seen, complete: false });
    } else if (failure !== undefined) {
      await this.finish(message, { status: "failed", error: redact(failure, secrets).slice(0, 2000) });
    } else if (done !== undefined && exitCode === 0 && errorLine === undefined) {
      await this.finish(message, { status: "succeeded", cursor: done.cursor, seen: done.seen, complete: done.complete, ...(sampleTitle === undefined ? {} : { sampleTitle: sampleTitle.slice(0, 500) }) });
    } else {
      const reason = errorLine ?? (stderr.trim() === "" ? `The connector ended with exit code ${String(exitCode)} without a result.` : `The connector ended with exit code ${String(exitCode)}: ${stderr.trim()}`);
      await this.finish(message, { status: "failed", error: redact(reason, secrets).slice(0, 2000) });
    }
  }

  // ------------------------------------------------------------------ HTTP

  private url(runId: string, suffix: string): string {
    return new URL(`${CONNECTOR_RUN_PATH}/${runId}/${suffix}`, this.options.serverUrl).toString();
  }

  private headers(extra: Record<string, string>): Record<string, string> {
    return { [HOST_ID_HEADER]: this.options.hostId, authorization: `Bearer ${this.options.hostToken}`, ...extra };
  }

  private async pause(attempt: number): Promise<void> {
    const base = this.options.retryDelayMs ?? 1000;
    await new Promise<void>((resolve) => setTimeout(resolve, base * 2 ** attempt));
  }

  /** Uploads a batch; retries on network errors and server errors, fails at once on a refusal. */
  private async upload(runId: string, documents: readonly ConnectorDocument[]): Promise<ConnectorDocumentBatchResponse> {
    const body = new TextEncoder().encode(JSON.stringify({ documents }));
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await this.fetchImpl(this.url(runId, "documents"), { method: "POST", headers: this.headers({ "content-type": "application/octet-stream", [UPLOAD_HEADER]: "1" }), body });
        if (response.ok) {
          return ConnectorDocumentBatchResponse.parse(await response.json());
        }
        if (response.status < 500 && response.status !== 429) {
          throw new Error(`The server refused the documents (${String(response.status)}).`);
        }
      } catch (error: unknown) {
        if (error instanceof Error && error.message.startsWith("The server refused")) {
          throw error;
        }
        if (attempt + 1 >= UPLOAD_ATTEMPTS) {
          throw error;
        }
      }
      if (attempt + 1 >= UPLOAD_ATTEMPTS) {
        throw new Error("The server did not take the documents.");
      }
      await this.pause(attempt);
    }
  }

  /** Reports the end of the run; retried for a long time because the result must not get lost. */
  private async finish(message: RunConnectorMessage, result: Omit<ConnectorRunFinishInput, "seen" | "complete" | "cursor"> & Partial<Pick<ConnectorRunFinishInput, "seen" | "complete" | "cursor">>): Promise<void> {
    const body = JSON.stringify(result);
    for (let attempt = 0; attempt < FINISH_ATTEMPTS; attempt += 1) {
      try {
        const response = await this.fetchImpl(this.url(message.runId, "finish"), { method: "POST", headers: this.headers({ "content-type": "application/json" }), body });
        if (response.ok || (response.status >= 400 && response.status < 500 && response.status !== 429)) {
          return;
        }
      } catch {
        // try again
      }
      await this.pause(attempt);
    }
    this.options.logger.error(`The end of connector run ${message.runId} could not be reported to the server.`);
  }
}
