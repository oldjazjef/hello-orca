import type { ConnectorDocument, ConnectorManifest, ConnectorRunMode, ConnectorSettingValues } from "@orca/protocol";

/** What a connector gets for one run. Everything it needs from the outside comes through here, so tests can replace it. */
export interface ConnectorContext {
  /** Non-secret settings (host folders are already rewritten to their path in the container). */
  readonly settings: ConnectorSettingValues;
  /** Secret settings; never logged. */
  readonly secrets: Readonly<Record<string, string>>;
  /** Cursor of the previous run (`null` = first run); only for connectors that can `changesSince`. */
  readonly cursor: string | null;
  /** At most this many documents (cost brake). In `test` mode 1. */
  readonly limit: number;
  readonly mode: ConnectorRunMode;
  readonly fetch: typeof fetch;
  readonly signal: AbortSignal;
  readonly now: () => Date;
  /** Progress and warnings for the host log (standard error); never put secrets here. */
  readonly log: (message: string) => void;
}

/** What `run` returns when the generator is done: the new cursor and whether the whole source was enumerated. */
export interface RunSummary {
  readonly cursor: string | null;
  readonly complete: boolean;
}

/** A connector: a manifest and code that streams documents. */
export interface Connector {
  readonly manifest: ConnectorManifest;
  /** Streams documents (new or changed since `ctx.cursor`, at most `ctx.limit`). */
  run(ctx: ConnectorContext): AsyncGenerator<ConnectorDocument, RunSummary>;
  /** Reads one document by its external ID (`null` if it does not exist). Optional; announced as capability `fetch`. */
  fetchOne?(ctx: ConnectorContext, externalId: string): Promise<ConnectorDocument | null>;
}

/** A problem with the settings or the source that the user can fix; the message is shown as is. */
export class ConnectorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConnectorError";
  }
}

/** Thrown on HTTP errors; `status` lets callers tell "not found" from "forbidden". */
export class HttpStatusError extends ConnectorError {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HttpStatusError";
  }
}
