import { describe, expect, it } from "vitest";
import { checkServer, type FetchFn } from "../src/server-check.js";

function fakeFetch(respond: () => Response): { fn: FetchFn; calls: string[] } {
  const calls: string[] = [];
  const fn: FetchFn = (url) => {
    calls.push(url);
    return Promise.resolve(respond());
  };
  return { fn, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("checkServer", () => {
  it("checks /api/health on the origin and reads the version", async () => {
    const { fn, calls } = fakeFetch(() => json({ status: "ok", version: "1.2.3", info: {}, details: {} }));
    const result = await checkServer("http://localhost/pfad?x=1", fn);
    expect(calls).toEqual(["http://localhost/api/health"]);
    expect(result).toEqual({ ok: true, version: "1.2.3" });
  });

  it("accepts a valid response without a version", async () => {
    const { fn } = fakeFetch(() => json({ status: "ok", details: {} }));
    expect(await checkServer("http://localhost", fn)).toEqual({ ok: true });
  });

  it("reports HTTP errors as not reachable", async () => {
    const { fn } = fakeFetch(() => new Response("kaputt", { status: 500 }));
    expect(await checkServer("http://localhost", fn)).toEqual({
      ok: false,
      error: "Server not reachable: HTTP 500.",
    });
  });

  it("reports a status other than ok", async () => {
    const { fn } = fakeFetch(() => json({ status: "error", details: {} }, 503));
    const result = await checkServer("http://localhost", fn);
    expect(result.ok).toBe(false);
  });

  it("reports a foreign response as an error", async () => {
    const { fn } = fakeFetch(() => json({ hallo: "welt" }));
    const result = await checkServer("http://localhost", fn);
    expect(result.ok).toBe(false);
  });

  it("reports network errors with detail", async () => {
    const fn: FetchFn = () => Promise.reject(new Error("ECONNREFUSED"));
    expect(await checkServer("http://localhost", fn)).toEqual({
      ok: false,
      error: "Server not reachable: ECONNREFUSED",
    });
  });

  it("names the cause on fetch failed", async () => {
    const fn: FetchFn = () => Promise.reject(new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") }));
    expect(await checkServer("http://localhost", fn)).toEqual({
      ok: false,
      error: "Server not reachable: connect ECONNREFUSED",
    });
  });

  it("aborts after the timeout", async () => {
    const fn: FetchFn = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      });
    const result = await checkServer("http://localhost", fn, 10);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("no response within");
    }
  });

  it("rejects an invalid address without fetching", async () => {
    const { fn, calls } = fakeFetch(() => json({ status: "ok" }));
    const result = await checkServer("not a url", fn);
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});
