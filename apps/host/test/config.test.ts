import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCapabilityOption } from "../src/capabilities.js";
import { ConfigStore, defaultConfigDir, type InstanceConfig, normalizeServerUrl } from "../src/config.js";
import { CliError } from "../src/errors.js";
import { parseJoinLink } from "../src/link.js";
import { credentialMounts } from "../src/mounts.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function store(): ConfigStore {
  const dir = mkdtempSync(join(tmpdir(), "orca-host-test-"));
  dirs.push(dir);
  return new ConfigStore(join(dir, "orca-host"));
}

const instance = (serverUrl: string, hostId = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01"): InstanceConfig => ({
  serverUrl,
  hostId,
  hostToken: "secret",
  name: "Laptop",
  capabilities: [{ name: "gpu" }],
  runnerImage: "orca-runner",
  runnerSecurityOpts: [],
  connectorRoots: [],
});

describe("ConfigStore", () => {
  it("saves with mode 0600 (folder 0700) and reads back", () => {
    const s = store();
    s.save(instance("https://orca.example.com/"));
    expect(statSync(s.filePath).mode & 0o777).toBe(0o600);
    expect(statSync(s.dir).mode & 0o777).toBe(0o700);
    expect(s.select(undefined)).toMatchObject({ serverUrl: "https://orca.example.com", hostToken: "secret", capabilities: [{ name: "gpu" }] });
  });

  it("keeps several instances per server URL and requires --server on ambiguity", () => {
    const s = store();
    s.save(instance("https://a.example.com"));
    s.save(instance("https://b.example.com:8443", "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d"));
    expect(() => s.select(undefined)).toThrow(/several instances/);
    expect(s.select("https://B.example.com:8443/").hostId).toBe("6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d");
    expect(() => s.select("https://c.example.com")).toThrow(CliError);
    s.save({ ...instance("https://a.example.com"), name: "Neu" });
    expect(s.instances()).toHaveLength(2);
  });

  it("reports missing joins understandably", () => {
    expect(() => store().select(undefined)).toThrow(/has not joined an instance yet/);
  });

  it("chooses the configuration folder from environment, XDG and home", () => {
    expect(defaultConfigDir({ ORCA_HOST_CONFIG_DIR: "/x" }, "/home/a")).toBe("/x");
    expect(defaultConfigDir({ XDG_CONFIG_HOME: "/xdg" }, "/home/a")).toBe("/xdg/orca-host");
    expect(defaultConfigDir({}, "/home/a")).toBe("/home/a/.config/orca-host");
  });
});

describe("Join-Link und Server-URL", () => {
  it("splits the link into server URL and token", () => {
    expect(parseJoinLink("https://Orca.Example.com/hosts/join/abc_DEF-123")).toEqual({ serverUrl: "https://orca.example.com", token: "abc_DEF-123" });
    expect(parseJoinLink("http://localhost:3000/hosts/join/tok?x=1")).toEqual({ serverUrl: "http://localhost:3000", token: "tok" });
  });

  it("rejects links without a token and foreign addresses", () => {
    expect(() => parseJoinLink("https://orca.example.com/invite/abc")).toThrow(/not a join link/);
    expect(() => parseJoinLink("https://orca.example.com/hosts/join/")).toThrow(/no token/);
    expect(() => normalizeServerUrl("ftp://x")).toThrow(CliError);
    expect(() => normalizeServerUrl("broken")).toThrow(CliError);
  });
});

describe("Capabilities und Mounts", () => {
  it("parses --capability name[=version]", () => {
    expect(parseCapabilityOption("gpu")).toEqual({ name: "gpu" });
    expect(parseCapabilityOption("comfyui=1.2")).toEqual({ name: "comfyui", version: "1.2" });
    expect(parseCapabilityOption("Capital Letters")).toBeUndefined();
    expect(parseCapabilityOption("")).toBeUndefined();
  });

  it("mounts only existing credentials for the git sidecar, all read-only, and never .gitconfig or CLI logins", () => {
    const present = new Set(["/home/ada/.claude", "/home/ada/.ssh", "/home/ada/.gitconfig", "/home/ada/.codex", "/home/ada/.git-credentials"]);
    const mounts = credentialMounts("/home/ada", (path: string) => present.has(path), undefined);
    expect(mounts).toEqual([
      { hostPath: "/home/ada/.git-credentials", containerPath: "/orca/host-login/git-credentials", readOnly: true },
      { hostPath: "/home/ada/.ssh", containerPath: "/orca/host-login/ssh", readOnly: true },
    ]);
  });

  it("takes the gh login from GH_CONFIG_DIR (Windows: %APPDATA%\\GitHub CLI)", () => {
    const appData = "/mnt/c/Users/ada/AppData/Roaming/GitHub CLI";
    const present = new Set([appData, "/mnt/c/Users/ada/.config/gh"]);
    const mounts = credentialMounts("/mnt/c/Users/ada", (path: string) => present.has(path), appData);
    expect(mounts).toEqual([{ hostPath: appData, containerPath: "/orca/host-login/gh", readOnly: true }]);
  });
});
