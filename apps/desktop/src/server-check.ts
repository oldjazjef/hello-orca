import { z } from "zod";
import { t } from "./i18n/index.js";

export const SERVER_CHECK_TIMEOUT_MS = 5000;

export type FetchFn = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export type ServerCheckResult = { ok: true; version?: string } | { ok: false; error: string };

const HealthBody = z.looseObject({
  status: z.string(),
  version: z.string().optional(),
});

/** Node `fetch` only reports "fetch failed"; the actual reason is in `cause`. */
function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) {
    return t("serverCheck.unknownFailure");
  }
  const cause = error.cause;
  return cause instanceof Error ? cause.message : error.message;
}

/** Checks `GET <origin>/api/health` of the hello-orca server. */
export async function checkServer(
  url: string,
  fetchFn: FetchFn = fetch,
  timeoutMs: number = SERVER_CHECK_TIMEOUT_MS,
): Promise<ServerCheckResult> {
  let target: string;
  try {
    target = new URL("/api/health", url).toString();
  } catch {
    return { ok: false, error: t("serverCheck.invalidAddress") };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetchFn(target, { signal: controller.signal });
    if (!response.ok) {
      return { ok: false, error: t("serverCheck.http", { status: response.status }) };
    }
    const json: unknown = await response.json();
    const body = HealthBody.safeParse(json);
    if (!body.success) {
      return { ok: false, error: t("serverCheck.notHealth") };
    }
    if (body.data.status !== "ok") {
      return { ok: false, error: t("serverCheck.status", { status: body.data.status }) };
    }
    return body.data.version === undefined ? { ok: true } : { ok: true, version: body.data.version };
  } catch (error: unknown) {
    if (controller.signal.aborted) {
      return { ok: false, error: t("serverCheck.timeout", { seconds: timeoutMs / 1000 }) };
    }
    return { ok: false, error: t("serverCheck.failure", { detail: describeFailure(error) }) };
  } finally {
    clearTimeout(timer);
  }
}
