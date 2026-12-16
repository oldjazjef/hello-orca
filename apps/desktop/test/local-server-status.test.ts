import { describe, expect, it } from "vitest";
import { parseComposePs, summarizeStack } from "../src/local-server/compose-status.js";

const line = (service: string, state: string, health = ""): string =>
  JSON.stringify({ ID: "x", Name: `hello-orca-${service}-1`, Service: service, State: state, Health: health, Status: "Up", ExitCode: 0 });

describe("parseComposePs", () => {
  it("reads one JSON object per line", () => {
    const result = parseComposePs([line("server", "running", "healthy"), line("postgres", "running", "healthy")].join("\n"));
    expect(result).toEqual({
      ok: true,
      services: [
        { service: "server", state: "running", health: "healthy", detail: "Up" },
        { service: "postgres", state: "running", health: "healthy", detail: "Up" },
      ],
    });
  });

  it("reads a JSON array (older Compose versions)", () => {
    const result = parseComposePs(`[${line("caddy", "running")}]`);
    expect(result).toMatchObject({ ok: true, services: [{ service: "caddy", health: null }] });
  });

  it("accepts empty output", () => {
    expect(parseComposePs("  \n")).toEqual({ ok: true, services: [] });
  });

  it("reports invalid JSON and wrong shapes", () => {
    expect(parseComposePs("kein json").ok).toBe(false);
    expect(parseComposePs('{"Service": 3}').ok).toBe(false);
    expect(parseComposePs("[1]").ok).toBe(false);
  });
});

describe("summarizeStack", () => {
  const entries = (server: [string, string], postgres: [string, string], caddy: [string, string]) =>
    [
      { service: "server", state: server[0], health: server[1] === "" ? null : server[1], detail: "" },
      { service: "postgres", state: postgres[0], health: postgres[1] === "" ? null : postgres[1], detail: "" },
      { service: "caddy", state: caddy[0], health: caddy[1] === "" ? null : caddy[1], detail: "" },
    ];

  it("without containers: stopped, all missing", () => {
    const summary = summarizeStack([]);
    expect(summary.phase).toBe("stopped");
    expect(summary.services.map((s) => s.state)).toEqual(["missing", "missing", "missing"]);
  });

  it("all running and healthy: running", () => {
    expect(summarizeStack(entries(["running", "healthy"], ["running", "healthy"], ["running", ""])).phase).toBe("running");
  });

  it("healthcheck still running: starting", () => {
    expect(summarizeStack(entries(["running", "starting"], ["running", "healthy"], ["created", ""])).phase).toBe("starting");
  });

  it("unhealthy service: degraded", () => {
    expect(summarizeStack(entries(["running", "unhealthy"], ["running", "healthy"], ["running", ""])).phase).toBe("degraded");
  });

  it("exited containers: stopped, single crash: degraded", () => {
    expect(summarizeStack(entries(["exited", ""], ["exited", ""], ["exited", ""])).phase).toBe("stopped");
    expect(summarizeStack(entries(["exited", ""], ["running", "healthy"], ["running", ""])).phase).toBe("degraded");
  });
});
