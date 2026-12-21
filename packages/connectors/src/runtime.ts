import { type ConnectorDocument, ConnectorOutputLine, ConnectorPackage, ConnectorRunRequest } from "@orca/protocol";
import { z } from "zod";
import { loadExternalConnector } from "./external.js";
import { builtinConnector } from "./registry.js";
import { type Connector, type ConnectorContext, ConnectorError } from "./types.js";

// Entry of the connector container (`node dist/runtime.js`): reads the run from the environment, runs the connector and writes one JSON
// line per document to standard output (`ConnectorOutputLine`). Standard error carries the log. The host reads the lines and uploads
// the documents; the container never sees the host token and never talks to the hello-orca server.

export interface RuntimeEnv {
  readonly ORCA_CONNECTOR_REQUEST?: string | undefined;
  readonly ORCA_CONNECTOR_SECRETS?: string | undefined;
  readonly ORCA_CONNECTOR_PACKAGE?: string | undefined;
}

export interface RuntimeIo {
  /** One line of standard output (without the newline). */
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

export interface RuntimeDeps {
  readonly fetch: typeof fetch;
  readonly now: () => Date;
  readonly signal: AbortSignal;
  /** Loads an approved external connector; replaceable for tests. */
  readonly loadExternal: (pkg: Exclude<ConnectorPackage, { origin: "builtin" }>, connectorId: string) => Promise<Connector>;
}

const Secrets = z.record(z.string(), z.string());

/** Removes the values of secrets from a text before it leaves the container. */
export function redactSecretValues(text: string, secrets: Readonly<Record<string, string>>): string {
  let result = text;
  for (const value of Object.values(secrets)) {
    if (value.length >= 4) {
      result = result.split(value).join("[redacted]");
    }
  }
  return result;
}

/** Runs one connector run; returns the process exit code (0 = success). */
export async function runFromEnvironment(env: RuntimeEnv, io: RuntimeIo, deps: RuntimeDeps): Promise<number> {
  let secrets: Record<string, string> = {};
  const fail = (message: string): number => {
    io.out(JSON.stringify(ConnectorOutputLine.parse({ type: "error", message: redactSecretValues(message, secrets).slice(0, 2000) })));
    return 1;
  };
  let request: ConnectorRunRequest;
  let pkg: ConnectorPackage;
  try {
    request = ConnectorRunRequest.parse(JSON.parse(env.ORCA_CONNECTOR_REQUEST ?? "null"));
    secrets = Secrets.parse(JSON.parse(env.ORCA_CONNECTOR_SECRETS ?? "{}"));
    pkg = ConnectorPackage.parse(JSON.parse(env.ORCA_CONNECTOR_PACKAGE ?? '{"origin":"builtin"}'));
  } catch {
    return fail("The run request is invalid.");
  }
  try {
    const connector = pkg.origin === "builtin" ? builtinConnector(request.connectorId) : await deps.loadExternal(pkg, request.connectorId);
    if (connector === undefined) {
      return fail(`This host's image does not contain the connector "${request.connectorId}".`);
    }
    const ctx: ConnectorContext = {
      settings: request.settings,
      secrets,
      cursor: request.cursor,
      limit: request.mode === "test" ? 1 : request.limit,
      mode: request.mode,
      fetch: deps.fetch,
      signal: deps.signal,
      now: deps.now,
      log: (message) => {
        io.err(redactSecretValues(message, secrets));
      },
    };
    const generator = connector.run(ctx);
    let seen = 0;
    for (;;) {
      const next = await generator.next();
      if (next.done === true) {
        io.out(JSON.stringify(ConnectorOutputLine.parse({ type: "done", cursor: next.value.cursor, seen, complete: next.value.complete && request.mode === "sync" })));
        return 0;
      }
      const document: ConnectorDocument = next.value;
      io.out(JSON.stringify(ConnectorOutputLine.parse({ type: "document", document })));
      seen += 1;
      if (seen >= ctx.limit) {
        // The connector may finish right after the last allowed document and then knows its cursor; ask once more.
        const after = await generator.next();
        if (after.done === true) {
          io.out(JSON.stringify(ConnectorOutputLine.parse({ type: "done", cursor: after.value.cursor, seen, complete: after.value.complete && request.mode === "sync" })));
          return 0;
        }
        await generator.return({ cursor: request.cursor, complete: false });
        io.out(JSON.stringify(ConnectorOutputLine.parse({ type: "done", cursor: null, seen, complete: false })));
        return 0;
      }
    }
  } catch (error: unknown) {
    const message = error instanceof ConnectorError ? error.message : `Unexpected error: ${error instanceof Error ? error.message : String(error)}`;
    return fail(message);
  }
}

/** Starts a run in a real container (see `main.ts`). */
export async function main(): Promise<void> {
  const controller = new AbortController();
  process.once("SIGTERM", () => {
    controller.abort();
  });
  const code = await runFromEnvironment(
    { ORCA_CONNECTOR_REQUEST: process.env["ORCA_CONNECTOR_REQUEST"], ORCA_CONNECTOR_SECRETS: process.env["ORCA_CONNECTOR_SECRETS"], ORCA_CONNECTOR_PACKAGE: process.env["ORCA_CONNECTOR_PACKAGE"] },
    {
      out: (line) => {
        process.stdout.write(`${line}\n`);
      },
      err: (line) => {
        process.stderr.write(`${line}\n`);
      },
    },
    { fetch, now: () => new Date(), signal: controller.signal, loadExternal: loadExternalConnector },
  );
  process.exitCode = code;
}
