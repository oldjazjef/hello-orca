import type { ConnectorDocument, ConnectorSettingValues } from "@orca/protocol";
import type { Connector, ConnectorContext } from "../src/types.js";

export interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: string | undefined;
}

export type Handler = (request: RecordedRequest) => Response | undefined;

/** A fetch that answers from handlers (first one that returns a response wins) and records every request; unknown URLs are a 404. */
export function mockFetch(...handlers: Handler[]): { fetch: typeof fetch; requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const replacement = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const request: RecordedRequest = { url, method: init?.method ?? "GET", headers, body: typeof init?.body === "string" ? init.body : undefined };
    requests.push(request);
    for (const handler of handlers) {
      const response = handler(request);
      if (response !== undefined) {
        return Promise.resolve(response);
      }
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };
  return { fetch: replacement, requests };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export function html(body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status: 200, headers: { "content-type": "text/html", ...headers } });
}

export function context(overrides: Partial<ConnectorContext> & { settings: ConnectorSettingValues }): ConnectorContext {
  return {
    secrets: {},
    cursor: null,
    limit: 100,
    mode: "sync",
    fetch: mockFetch().fetch,
    signal: new AbortController().signal,
    now: () => new Date("2026-03-01T12:00:00Z"),
    log: () => undefined,
    ...overrides,
  };
}

/** Drains a connector run: the documents and the returned summary. */
export async function collect(connector: Connector, ctx: ConnectorContext): Promise<{ documents: ConnectorDocument[]; cursor: string | null; complete: boolean }> {
  const generator = connector.run(ctx);
  const documents: ConnectorDocument[] = [];
  for (;;) {
    const next = await generator.next();
    if (next.done === true) {
      return { documents, cursor: next.value.cursor, complete: next.value.complete };
    }
    documents.push(next.value);
  }
}
