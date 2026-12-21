import { describe, expect, it } from "vitest";
import { expandVariableRefs, HARNESS_PLUGINS, isEnvReference, isReservedEnvName, NETWORK_DEFAULT_ALLOW, NetworkConfig, networkHostProblem, networkPolicyOf, parseHarnessState } from "@orca/protocol";

describe("Harness protocol", () => {
  it("knows all twelve plugins with defaults", () => {
    expect(HARNESS_PLUGINS.map((plugin) => plugin.id).sort()).toEqual(
      ["board", "browser", "economy", "environment", "limits", "mcp-servers", "memory", "network", "sandbox", "scratchpad", "session", "usage", "verify"],
    );
    expect(HARNESS_PLUGINS.filter((plugin) => plugin.defaultEnabled).map((plugin) => plugin.id).sort()).toEqual(["board", "browser", "economy", "limits", "network", "scratchpad", "session", "usage", "verify"]);
    expect(parseHarnessState("economy", true, {})).toMatchObject({ ok: true, state: { config: { maxOutputChars: 12_000, compactAtTokens: 200_000, subagentModel: "sonnet" } } });
    expect(parseHarnessState("economy", true, { subagentModel: "", maxOutputChars: null })).toMatchObject({ ok: true, state: { config: { subagentModel: null, maxOutputChars: null } } });
    expect(parseHarnessState("economy", true, { maxOutputChars: 100 }).ok).toBe(false);
    expect(parseHarnessState("session", true, {})).toMatchObject({ ok: true, state: { config: { maxColdTokens: 60_000 } } });
  });

  it("checks configurations and blocks reserved variables", () => {
    expect(parseHarnessState("verify", true, { command: "pnpm test", maxRepairRounds: 9 }).ok).toBe(false);
    expect(parseHarnessState("verify", true, {})).toMatchObject({ ok: true, state: { config: { command: null, autoDetect: true, maxRepairRounds: 2 } } });
    expect(parseHarnessState("limits", true, {})).toMatchObject({ ok: true, state: { config: { maxJobs: 25, maxRuntimeMinutes: 360, maxCostUsd: null, maxTokens: null } } });
    expect(parseHarnessState("limits", true, { maxJobs: 1 }).ok).toBe(false);
    expect(parseHarnessState("verify", true, { command: "pnpm test", maxRepairRounds: 2 }).ok).toBe(true);
    expect(isReservedEnvName("PATH")).toBe(true);
    expect(isReservedEnvName("MY_TOKEN")).toBe(false);
  });

  it("replaces variable references, unknown ones stay empty", () => {
    expect(expandVariableRefs("a=${A} b=${B}", new Map([["A", "1"]]))).toBe("a=1 b=");
  });
});

describe("Plugin \"Network\"", () => {
  it.each(["api.example.com", "*.example.com", "a-b.example.co.uk", "xn--mnchen-3ya.de", "example.test"])("allows %s", (host) => {
    expect(networkHostProblem(host)).toBeUndefined();
  });

  it.each([
    "Example.com",
    "https://example.com",
    "example.com/path",
    "example.com:443",
    "user@example.com",
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "::1",
    "[::1]",
    "localhost",
    "*.com",
    "*",
    "*example.com",
    "a.*.example.com",
    "exa mple.com",
    "-a.example.com",
    "a..example.com",
    "example.com.",
    "",
    `${"a".repeat(64)}.example.com`,
  ])("rejects %j", (host) => {
    expect(networkHostProblem(host)).toBeDefined();
  });

  it("checks the configuration: at most 100 entries, no duplicates, no foreign fields", () => {
    expect(NetworkConfig.parse({})).toEqual({ allow: [] });
    expect(NetworkConfig.safeParse({ allow: Array.from({ length: 100 }, (_, index) => `h${String(index)}.example.com`) }).success).toBe(true);
    expect(NetworkConfig.safeParse({ allow: Array.from({ length: 101 }, (_, index) => `h${String(index)}.example.com`) }).success).toBe(false);
    expect(NetworkConfig.safeParse({ allow: ["a.example.com", "a.example.com"] }).success).toBe(false);
    expect(NetworkConfig.safeParse({ allow: [], extra: 1 }).success).toBe(false);
    expect(parseHarnessState("network", true, { allow: ["http://x.com"] }).ok).toBe(false);
  });

  it("forms the policy: on = built-in list plus project without duplicates, off = open", () => {
    expect(networkPolicyOf(false, { allow: ["a.example.com"] })).toEqual({ mode: "open" });
    const policy = networkPolicyOf(true, { allow: ["a.example.com", "api.anthropic.com"] });
    expect(policy).toEqual({ mode: "allowlist", allow: [...NETWORK_DEFAULT_ALLOW, "a.example.com"] });
  });

  it("has only valid entries in the built-in list", () => {
    expect(NETWORK_DEFAULT_ALLOW.filter((host) => networkHostProblem(host) !== undefined)).toEqual([]);
    expect(new Set(NETWORK_DEFAULT_ALLOW).size).toBe(NETWORK_DEFAULT_ALLOW.length);
  });
});

describe("isEnvReference", () => {
  it("recognizes pure ${NAME} references and treats fixed values as secrets", () => {
    expect(isEnvReference("${SENTRY_TOKEN}")).toBe(true);
    expect(isEnvReference("${A}${B}")).toBe(true);
    expect(isEnvReference("sntrys_abc")).toBe(false);
    expect(isEnvReference("Bearer ${TOKEN}")).toBe(false);
    expect(isEnvReference("${}")).toBe(false);
    expect(isEnvReference("")).toBe(false);
  });
});
