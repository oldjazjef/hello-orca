import { z } from "zod";

export const SERVER_CHECK_TIMEOUT_MS = 5000;

export type FetchFn = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export type ServerCheckResult = { ok: true; version?: string } | { ok: false; error: string };

const HealthBody = z.looseObject({
  status: z.string(),
  version: z.string().optional(),
});

/** Node-`fetch` meldet nur „fetch failed“; die eigentliche Ursache steckt in `cause`. */
function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) {
    return "unbekannter Fehler";
  }
  const cause = error.cause;
  return cause instanceof Error ? cause.message : error.message;
}

/** Prüft `GET <origin>/api/health` des hello-orca-Servers. */
export async function checkServer(
  url: string,
  fetchFn: FetchFn = fetch,
  timeoutMs: number = SERVER_CHECK_TIMEOUT_MS,
): Promise<ServerCheckResult> {
  let target: string;
  try {
    target = new URL("/api/health", url).toString();
  } catch {
    return { ok: false, error: "Server nicht erreichbar: ungültige Adresse." };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetchFn(target, { signal: controller.signal });
    if (!response.ok) {
      return { ok: false, error: `Server nicht erreichbar: HTTP ${String(response.status)}.` };
    }
    const json: unknown = await response.json();
    const body = HealthBody.safeParse(json);
    if (!body.success) {
      return { ok: false, error: "Server nicht erreichbar: die Antwort ist keine hello-orca-Health-Antwort." };
    }
    if (body.data.status !== "ok") {
      return { ok: false, error: `Server meldet den Status „${body.data.status}“.` };
    }
    return body.data.version === undefined ? { ok: true } : { ok: true, version: body.data.version };
  } catch (error: unknown) {
    if (controller.signal.aborted) {
      return { ok: false, error: `Server nicht erreichbar: keine Antwort innerhalb von ${String(timeoutMs / 1000)} Sekunden.` };
    }
    return { ok: false, error: `Server nicht erreichbar: ${describeFailure(error)}` };
  } finally {
    clearTimeout(timer);
  }
}
