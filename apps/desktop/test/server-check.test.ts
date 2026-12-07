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
  it("prüft /api/health auf der Origin und liest die Version", async () => {
    const { fn, calls } = fakeFetch(() => json({ status: "ok", version: "1.2.3", info: {}, details: {} }));
    const result = await checkServer("http://localhost/pfad?x=1", fn);
    expect(calls).toEqual(["http://localhost/api/health"]);
    expect(result).toEqual({ ok: true, version: "1.2.3" });
  });

  it("akzeptiert eine gültige Antwort ohne Version", async () => {
    const { fn } = fakeFetch(() => json({ status: "ok", details: {} }));
    expect(await checkServer("http://localhost", fn)).toEqual({ ok: true });
  });

  it("meldet HTTP-Fehler als nicht erreichbar", async () => {
    const { fn } = fakeFetch(() => new Response("kaputt", { status: 500 }));
    expect(await checkServer("http://localhost", fn)).toEqual({
      ok: false,
      error: "Server nicht erreichbar: HTTP 500.",
    });
  });

  it("meldet einen Status ungleich ok", async () => {
    const { fn } = fakeFetch(() => json({ status: "error", details: {} }, 503));
    const result = await checkServer("http://localhost", fn);
    expect(result.ok).toBe(false);
  });

  it("meldet eine fremde Antwort als Fehler", async () => {
    const { fn } = fakeFetch(() => json({ hallo: "welt" }));
    const result = await checkServer("http://localhost", fn);
    expect(result.ok).toBe(false);
  });

  it("meldet Netzwerkfehler mit Detail", async () => {
    const fn: FetchFn = () => Promise.reject(new Error("ECONNREFUSED"));
    expect(await checkServer("http://localhost", fn)).toEqual({
      ok: false,
      error: "Server nicht erreichbar: ECONNREFUSED",
    });
  });

  it("nennt bei fetch failed die Ursache", async () => {
    const fn: FetchFn = () => Promise.reject(new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") }));
    expect(await checkServer("http://localhost", fn)).toEqual({
      ok: false,
      error: "Server nicht erreichbar: connect ECONNREFUSED",
    });
  });

  it("bricht nach dem Timeout ab", async () => {
    const fn: FetchFn = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      });
    const result = await checkServer("http://localhost", fn, 10);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("keine Antwort innerhalb von");
    }
  });

  it("lehnt eine ungültige Adresse ohne Fetch ab", async () => {
    const { fn, calls } = fakeFetch(() => json({ status: "ok" }));
    const result = await checkServer("nicht eine url", fn);
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});
