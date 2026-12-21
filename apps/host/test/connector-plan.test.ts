import { mkdirSync, mkdtempSync, rmSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunConnectorMessage } from "@orca/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { CONNECTOR_SCRIPT, connectorFolder, ENV_PACKAGE, ENV_REQUEST, ENV_SECRETS, isInside, planConnectorRun } from "../src/connector-plan.js";

const RUN = "0a1b2c3d-0000-4000-8000-000000000001";

function message(overrides: Record<string, unknown> = {}): RunConnectorMessage {
  return RunConnectorMessage.parse({
    type: "runConnector",
    runId: RUN,
    projectId: "0a1b2c3d-0000-4000-8000-000000000002",
    sourceId: "0a1b2c3d-0000-4000-8000-000000000003",
    connector: { id: "jira", name: "Jira", version: "1.0.0", package: { origin: "builtin" } },
    mode: "sync",
    settings: { baseUrl: "https://acme.atlassian.net", jql: "project = X" },
    secrets: { apiToken: "super-secret-token-value" },
    pathKeys: [],
    cursor: "2026-01-01T00:00:00.000Z",
    limit: 50,
    network: { mode: "allowlist", allow: ["acme.atlassian.net"] },
    timeoutMs: 600_000,
    ...overrides,
  });
}

const identity = (path: string): string | undefined => path;
const options = { image: "orca-runner", user: "1000:1000", roots: [], realpath: identity };

function valueAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

function plan(overrides: Record<string, unknown> = {}, extra: { image?: string; user?: string | undefined; roots?: never[]; realpath?: typeof options.realpath } = {}) {
  const result = planConnectorRun(message(overrides), { ...options, ...extra });
  if (!result.ok) {
    throw new Error(result.error);
  }
  return result.plan;
}

describe("planConnectorRun", () => {
  it("runs a hardened one-shot container of the runner image with the connector runtime", () => {
    const { args, containerName } = plan();
    expect(containerName).toBe(`orca-connector-${RUN}`);
    expect(args.slice(0, 5)).toEqual(["run", "--rm", "--init", "--name", containerName]);
    expect(args).toEqual(expect.arrayContaining(["--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "256", "--user", "1000:1000", "--label", `orca.connector-run=${RUN}`]));
    expect(valueAfter(args, "--memory")).toBe("1g");
    expect(valueAfter(args, "--tmpfs")).toBe("/tmp:rw,noexec,nosuid,size=256m");
    expect(args.slice(-4)).toEqual(["--entrypoint", "node", "orca-runner", CONNECTOR_SCRIPT]);
    expect(args).not.toContain("--privileged");
    expect(args.join(" ")).not.toContain("docker.sock");
  });

  it("passes request, secrets and package only through the environment, never in the arguments", () => {
    const { args, env } = plan();
    const joined = args.join("\n");
    expect(joined).not.toContain("super-secret-token-value");
    expect(joined).not.toContain("project = X");
    expect(joined).not.toContain("2026-01-01T00:00:00.000Z");
    for (const name of [ENV_REQUEST, ENV_SECRETS, ENV_PACKAGE]) {
      expect(args).toContain(name);
      expect(args[args.indexOf(name) - 1]).toBe("--env");
    }
    expect(JSON.parse(env[ENV_SECRETS] ?? "")).toEqual({ apiToken: "super-secret-token-value" });
    expect(JSON.parse(env[ENV_REQUEST] ?? "")).toEqual({ connectorId: "jira", mode: "sync", settings: { baseUrl: "https://acme.atlassian.net", jql: "project = X" }, cursor: "2026-01-01T00:00:00.000Z", limit: 50 });
    expect(JSON.parse(env[ENV_PACKAGE] ?? "")).toEqual({ origin: "builtin" });
  });

  it("never gives the container the host token or the server address", () => {
    const { args, env } = plan();
    expect(args.join(" ")).not.toMatch(/token|HOST_ID|serverUrl/i);
    expect(Object.keys(env).sort()).toEqual([ENV_PACKAGE, ENV_REQUEST, ENV_SECRETS].sort());
  });

  it("carries an approved external package as it was approved", () => {
    const pkg = { origin: "npm", spec: "orca-linear", version: "1.2.3", integrity: `sha512-${"A".repeat(86)}==` };
    const { env } = plan({ connector: { id: "linear", name: "Linear", version: "1.2.3", package: pkg } });
    expect(JSON.parse(env[ENV_PACKAGE] ?? "")).toEqual(pkg);
  });

  it("gives no network without hosts, the egress proxy for an allowlist, the open network on request", () => {
    const none = plan({ network: { mode: "none" } });
    expect(valueAfter(none.args, "--network")).toBe("none");
    expect(none.egress).toBeUndefined();

    const allowlist = plan();
    expect(allowlist.egress).toEqual({ allow: ["acme.atlassian.net"] });
    expect(valueAfter(allowlist.args, "--network")).toBe(`orca-net-${RUN}`);
    expect(allowlist.args).toContain(`HTTPS_PROXY=http://orca-proxy-${RUN}:3128`);
    expect(allowlist.args).toContain("NODE_USE_ENV_PROXY=1");

    const open = plan({ network: { mode: "open" } });
    expect(open.args).not.toContain("--network");
    expect(open.egress).toBeUndefined();
    expect(open.args.join(" ")).not.toContain("PROXY");
  });

  it("leaves out --user on Windows hosts", () => {
    expect(plan({}, { user: undefined }).args).not.toContain("--user");
  });
});

describe("host folders", () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-connector-plan-"));
  const root = realpathSync(dir);
  mkdirSync(join(root, "vaults", "notes"), { recursive: true });
  mkdirSync(join(root, "other"), { recursive: true });
  symlinkSync(join(root, "other"), join(root, "vaults", "escape"));
  const real = (path: string): string | undefined => {
    try {
      return realpathSync(path);
    } catch {
      return undefined;
    }
  };
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const folderMessage = (value: string) => message({ connector: { id: "obsidian", name: "Obsidian", version: "1.0.0", package: { origin: "builtin" } }, settings: { vaultPath: value }, secrets: {}, pathKeys: ["vaultPath"], network: { mode: "none" } });
  const withRoots = { ...options, roots: [join(root, "vaults")], realpath: real };

  it("mounts an allowed folder read-only and rewrites the setting to the path in the container", () => {
    const result = planConnectorRun(folderMessage(join(root, "vaults", "notes")), withRoots);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(valueAfter(result.plan.args, "--volume")).toBe(`${join(root, "vaults", "notes")}:/orca/mounts/vaultPath:ro`);
    expect(JSON.parse(result.plan.env[ENV_REQUEST] ?? "")).toMatchObject({ settings: { vaultPath: "/orca/mounts/vaultPath" } });
    expect(result.plan.args.join(" ")).not.toContain(root + "/other");
  });

  it("refuses everything without configured roots", () => {
    const result = planConnectorRun(folderMessage(join(root, "vaults", "notes")), { ...withRoots, roots: [] });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain("connectorRoots");
  });

  it("refuses folders outside the roots, relative paths, missing folders and symbolic links that leave the root", () => {
    for (const value of [join(root, "other"), "relative/vault", join(root, "vaults", "missing"), join(root, "vaults", "escape"), join(root, "vaults", "..", "other"), "/"]) {
      expect(planConnectorRun(folderMessage(value), withRoots).ok, value).toBe(false);
    }
  });

  it("refuses a path setting that is not text", () => {
    expect(planConnectorRun(message({ settings: { vaultPath: 5 }, pathKeys: ["vaultPath"] }), withRoots).ok).toBe(false);
  });

  it("knows what is inside a folder", () => {
    expect(isInside("/a/b", "/a/b")).toBe(true);
    expect(isInside("/a/b", "/a/b/c")).toBe(true);
    expect(isInside("/a/b", "/a/bc")).toBe(false);
    expect(isInside("/a/b", "/a")).toBe(false);
    expect(connectorFolder("/", { roots: [], realpath: identity }).ok).toBe(false);
  });
});
