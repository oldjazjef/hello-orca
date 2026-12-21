import { z } from "zod";
import { ConnectorError, type ConnectorContext, HttpStatusError } from "./types.js";

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const MAX_RETRIES = 3;

export interface HttpOptions {
  readonly headers?: Readonly<Record<string, string>>;
  readonly method?: "GET" | "POST";
  readonly body?: string;
}

/** `Authorization: Basic …` for Atlassian Cloud (email + API token). */
export function basicAuth(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;
}

/** The successful response of a request (with retries on 429 and 503); HTTP errors become a `HttpStatusError` without ever echoing request headers. */
async function fetchOk(ctx: Pick<ConnectorContext, "fetch" | "signal" | "log">, url: string, options: HttpOptions): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response;
    try {
      response = await ctx.fetch(url, {
        method: options.method ?? "GET",
        headers: { "user-agent": "hello-orca-connector", accept: "*/*", ...options.headers },
        ...(options.body === undefined ? {} : { body: options.body }),
        signal: ctx.signal,
        redirect: "follow",
      });
    } catch (error: unknown) {
      throw new ConnectorError(`${hostOf(url)} is not reachable: ${error instanceof Error ? error.message : String(error)}`);
    }
    if ((response.status === 429 || response.status === 503) && attempt < MAX_RETRIES) {
      const wait = Math.min(10, Number(response.headers.get("retry-after") ?? "1")) || 1;
      ctx.log(`${hostOf(url)} answered ${String(response.status)}; waiting ${String(wait)} s.`);
      await sleep(wait * 1000, ctx.signal);
      continue;
    }
    if (!response.ok) {
      throw new HttpStatusError(response.status, describeStatus(response.status, url));
    }
    return response;
  }
}

/** Text of a response with a size limit. */
export async function fetchText(ctx: Pick<ConnectorContext, "fetch" | "signal" | "log">, url: string, options: HttpOptions = {}): Promise<{ text: string; headers: Headers; status: number }> {
  const response = await fetchOk(ctx, url, options);
  const text = await response.text();
  if (text.length > MAX_RESPONSE_BYTES) {
    throw new ConnectorError(`The answer of ${hostOf(url)} is too large.`);
  }
  return { text, headers: response.headers, status: response.status };
}

/** Bytes of a response (a file download) with the same size limit. */
export async function fetchBytes(ctx: Pick<ConnectorContext, "fetch" | "signal" | "log">, url: string, options: HttpOptions = {}): Promise<Buffer> {
  const response = await fetchOk(ctx, url, options);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_RESPONSE_BYTES) {
    throw new ConnectorError(`A file of ${hostOf(url)} is too large.`);
  }
  return bytes;
}

/** JSON of a response, parsed with the schema (every external answer is checked). */
export async function fetchJson<S extends z.ZodType>(ctx: Pick<ConnectorContext, "fetch" | "signal" | "log">, url: string, schema: S, options: HttpOptions = {}): Promise<z.output<S>> {
  const { text } = await fetchText(ctx, url, { ...options, headers: { accept: "application/json", ...options.headers } });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ConnectorError(`${hostOf(url)} did not answer with JSON (is the address right?).`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new ConnectorError(`${hostOf(url)} answered in an unexpected format: ${parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`);
  }
  return parsed.data;
}

function describeStatus(status: number, url: string): string {
  const host = hostOf(url);
  if (status === 401) {
    return `${host} rejected the credentials (401). Check the account and its token or secret.`;
  }
  if (status === 403) {
    return `${host} denied access (403). The account may lack the permission.`;
  }
  if (status === 404) {
    return `${host} does not know this address (404).`;
  }
  return `${host} answered with HTTP ${String(status)}.`;
}

export function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : "The source";
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

/** A web address the user typed, normalized: https by default, no query or fragment, no trailing slash. */
export interface BaseUrl {
  readonly origin: string;
  /** Path without trailing slash (`""` for the root). */
  readonly path: string;
  /** `origin + path`. */
  readonly href: string;
}

export function normalizeBaseUrl(value: string, label: string): BaseUrl {
  const text = value.trim();
  const url = URL.canParse(text) ? new URL(text) : URL.canParse(`https://${text}`) ? new URL(`https://${text}`) : undefined;
  if (url === undefined || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new ConnectorError(`"${label}" is not a valid web address.`);
  }
  const path = url.pathname.replace(/\/+$/, "");
  return { origin: url.origin, path, href: `${url.origin}${path}` };
}
