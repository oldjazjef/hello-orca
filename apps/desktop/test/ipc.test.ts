import { describe, expect, it } from "vitest";
import { ConfigResult, ServerUrlPayload, SaveServerUrlResult, TestServerResult } from "../src/ipc.js";

describe("IPC schemas", () => {
  it("validates the input for server addresses", () => {
    expect(ServerUrlPayload.safeParse("http://localhost").success).toBe(true);
    expect(ServerUrlPayload.safeParse({ url: "x" }).success).toBe(false);
    expect(ServerUrlPayload.safeParse("x".repeat(3000)).success).toBe(false);
  });

  it("validates the configuration response", () => {
    expect(ConfigResult.safeParse({ serverUrl: null, defaultUrl: "http://localhost" }).success).toBe(true);
    expect(ConfigResult.safeParse({ serverUrl: 3, defaultUrl: "x" }).success).toBe(false);
  });

  it("distinguishes success and error for save and test", () => {
    expect(SaveServerUrlResult.safeParse({ ok: true }).success).toBe(true);
    expect(SaveServerUrlResult.safeParse({ ok: false, error: "x" }).success).toBe(true);
    expect(SaveServerUrlResult.safeParse({ ok: false }).success).toBe(false);
    expect(TestServerResult.safeParse({ ok: true, version: "1.0.0" }).success).toBe(true);
    expect(TestServerResult.safeParse({ ok: true }).success).toBe(true);
  });
});
