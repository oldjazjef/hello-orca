import { describe, expect, it } from "vitest";
import { ConnectorOutputLine, connectorAllowedHosts, connectorNetwork } from "@orca/protocol";
import { acceptLoaded, integrityMatches, integrityOf, packageArgument } from "../src/external.js";
import { BUILTIN_CONNECTORS } from "../src/registry.js";
import { redactSecretValues, runFromEnvironment } from "../src/runtime.js";
import { checkSettings } from "../src/validate.js";
import { confluenceManifest } from "../src/connectors/confluence.js";
import { obsidianManifest } from "../src/connectors/obsidian.js";
import { websiteManifest } from "../src/connectors/website.js";
import { json, mockFetch } from "./helpers.js";

function run(request: unknown, secrets: Record<string, string>, fetchImpl: typeof fetch) {
  const lines: string[] = [];
  const logs: string[] = [];
  const result = runFromEnvironment(
    { ORCA_CONNECTOR_REQUEST: JSON.stringify(request), ORCA_CONNECTOR_SECRETS: JSON.stringify(secrets) },
    { out: (line) => lines.push(line), err: (line) => logs.push(line) },
    { fetch: fetchImpl, now: () => new Date(), signal: new AbortController().signal, loadExternal: () => Promise.reject(new Error("not expected")) },
  );
  return { result, lines, logs };
}

describe("runtime", () => {
  const settings = { baseUrl: "https://acme.atlassian.net", email: "a@b.c", jql: "project = X" };
  const issue = (key: string) => ({ key, fields: { summary: key, updated: "2026-02-01T10:00:00.000Z", issuetype: { name: "Task" } } });

  it("writes one JSON line per document and a done line", async () => {
    const { fetch } = mockFetch(() => json({ issues: [issue("X-1"), issue("X-2")], isLast: true }));
    const { result, lines } = run({ connectorId: "jira", mode: "sync", settings, cursor: null, limit: 10 }, { apiToken: "secret-token" }, fetch);
    expect(await result).toBe(0);
    const parsed = lines.map((line) => ConnectorOutputLine.parse(JSON.parse(line)));
    expect(parsed.map((line) => line.type)).toEqual(["document", "document", "done"]);
    expect(parsed[2]).toEqual({ type: "done", cursor: "2026-02-01T10:00:00.000Z", seen: 2, complete: true });
  });

  it("keeps the cursor when the connector finishes right at the limit", async () => {
    const { fetch } = mockFetch(() => json({ issues: [issue("X-1"), issue("X-2")], isLast: true }));
    const { result, lines } = run({ connectorId: "jira", mode: "sync", settings, cursor: null, limit: 2 }, { apiToken: "secret-token" }, fetch);
    expect(await result).toBe(0);
    expect(ConnectorOutputLine.parse(JSON.parse(lines[lines.length - 1] ?? ""))).toEqual({ type: "done", cursor: "2026-02-01T10:00:00.000Z", seen: 2, complete: true });
  });

  it("test mode delivers one document and stops, never claiming completeness", async () => {
    const { fetch } = mockFetch(() => json({ issues: [issue("X-1"), issue("X-2")], nextPageToken: "n" }));
    const { result, lines } = run({ connectorId: "jira", mode: "test", settings, cursor: null, limit: 10 }, { apiToken: "secret-token" }, fetch);
    expect(await result).toBe(0);
    const types = lines.map((line) => ConnectorOutputLine.parse(JSON.parse(line)));
    expect(types.filter((line) => line.type === "document").length).toBe(1);
    expect(types[types.length - 1]).toMatchObject({ type: "done", complete: false });
  });

  it("reports errors as an error line without secrets and a non-zero exit code", async () => {
    const { fetch } = mockFetch(() => new Response("denied secret-token", { status: 403 }));
    const { result, lines } = run({ connectorId: "jira", mode: "sync", settings, cursor: null, limit: 10 }, { apiToken: "secret-token" }, fetch);
    expect(await result).toBe(1);
    const last = ConnectorOutputLine.parse(JSON.parse(lines[lines.length - 1] ?? ""));
    expect(last).toMatchObject({ type: "error" });
    expect(JSON.stringify(lines)).not.toContain("secret-token");
    const invalid = run("nonsense", {}, fetch);
    expect(await invalid.result).toBe(1);
    const unknown = run({ connectorId: "nope", mode: "sync", settings: {}, cursor: null, limit: 1 }, {}, fetch);
    expect(await unknown.result).toBe(1);
    expect(unknown.lines[0]).toContain("does not contain the connector");
  });

  it("redacts secret values", () => {
    expect(redactSecretValues("token=abcd1234 and abcd1234", { token: "abcd1234", short: "ab" })).toBe("token=[redacted] and [redacted]");
  });
});

describe("manifests and settings", () => {
  it("ships eight built-in connectors with unique ids, secrets marked and valid defaults", () => {
    expect(BUILTIN_CONNECTORS.map((connector) => connector.manifest.id)).toEqual(["confluence", "jira", "website", "obsidian", "mcp", "sharepoint", "notion", "google-drive"]);
    const secretKeys = BUILTIN_CONNECTORS.flatMap((connector) => connector.manifest.settings.filter((field) => field.secret).map((field) => `${connector.manifest.id}.${field.key}`));
    expect(secretKeys).toEqual(["confluence.apiToken", "jira.apiToken", "obsidian.gitToken", "mcp.authorization", "mcp.env", "sharepoint.clientSecret", "notion.token", "google-drive.serviceAccountJson", "google-drive.clientSecret", "google-drive.refreshToken"]);
  });

  it("checkSettings rejects unknown keys, secrets in settings, missing required fields and wrong types", () => {
    expect(checkSettings(confluenceManifest, { baseUrl: "https://a.test", email: "e", spaceKeys: "A" }, new Set(["apiToken"]))).toEqual({ ok: true, settings: { baseUrl: "https://a.test", email: "e", spaceKeys: "A" } });
    const bad = checkSettings(confluenceManifest, { baseUrl: "x y", apiToken: "leak", extra: "1" }, new Set());
    expect(bad.ok).toBe(false);
    expect(bad.ok ? [] : bad.errors).toEqual(expect.arrayContaining(['Unknown setting "extra".', '"API token" is a secret; send it with the secrets.', '"API token" is required.', '"E-mail of the account" is required.', '"Space keys" is required.']));
    expect(checkSettings(obsidianManifest, { vaultPath: "relative/path" }, new Set()).ok).toBe(false);
    expect(checkSettings(websiteManifest, { urls: "https://a.test", maxDepth: "deep" }, new Set()).ok).toBe(false);
  });

  it("derives the network from the manifest: hosts of the URL fields, none without, open on request", () => {
    expect(connectorAllowedHosts(confluenceManifest, { baseUrl: "https://Acme.atlassian.net/wiki" })).toEqual(["acme.atlassian.net"]);
    expect(connectorAllowedHosts(websiteManifest, { urls: "https://docs.test/a\nhttps://docs.test/sitemap.xml, other.test/x" })).toEqual(["docs.test", "other.test"]);
    expect(connectorAllowedHosts(obsidianManifest, { gitUrl: "git@github.com:me/vault.git" })).toEqual(["github.com"]);
    expect(connectorNetwork(obsidianManifest, { vaultPath: "/v" }, "allowlist")).toEqual({ mode: "none" });
    expect(connectorNetwork(confluenceManifest, { baseUrl: "https://a.test" }, "allowlist")).toEqual({ mode: "allowlist", allow: ["a.test"] });
    expect(connectorNetwork(confluenceManifest, { baseUrl: "https://a.test" }, "open")).toEqual({ mode: "open" });
  });
});

describe("external connectors", () => {
  it("checks the integrity of a tarball in constant time", () => {
    const bytes = new TextEncoder().encode("tarball");
    const integrity = integrityOf(bytes);
    expect(integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    expect(integrityMatches(integrity, integrityOf(bytes))).toBe(true);
    expect(integrityMatches(integrity, integrityOf(new TextEncoder().encode("other")))).toBe(false);
    expect(integrityMatches(integrity, "short")).toBe(false);
  });

  it("builds the package argument and accepts only a module that matches the approval", () => {
    expect(packageArgument({ origin: "npm", spec: "@acme/orca-notion", version: "1.2.3", integrity: "x" })).toBe("@acme/orca-notion@1.2.3");
    expect(packageArgument({ origin: "github", spec: "acme/orca-x", version: "a".repeat(40), integrity: "x" })).toBe(`github:acme/orca-x#${"a".repeat(40)}`);
    const manifest = { id: "notion", name: "Notion", version: "1.2.3", description: "", capabilities: ["list"], settings: [], webhook: false, network: { hostFields: [], hosts: ["api.notion.com"] } };
    const run = (): AsyncGenerator<never, { cursor: null; complete: true }> => (async function* () {
      yield* [];
      await Promise.resolve();
      return { cursor: null, complete: true as const };
    })();
    const exported = { connector: { manifest, run } };
    expect(acceptLoaded(exported, { connectorId: "notion", version: "1.2.3", origin: "npm" }, "1.2.3").manifest.id).toBe("notion");
    expect(() => acceptLoaded(exported, { connectorId: "other", version: "1.2.3", origin: "npm" }, "1.2.3")).toThrow(/approved/);
    expect(() => acceptLoaded(exported, { connectorId: "notion", version: "1.2.3", origin: "npm" }, "9.9.9")).toThrow(/approved version/);
    expect(() => acceptLoaded({ connector: { manifest } }, { connectorId: "notion", version: "x", origin: "github" }, undefined)).toThrow(/does not export/);
    expect(() => acceptLoaded({}, { connectorId: "notion", version: "x", origin: "github" }, undefined)).toThrow(/does not export/);
  });
});
