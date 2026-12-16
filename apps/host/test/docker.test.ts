import { describe, expect, it } from "vitest";
import { CliDocker, parseInspect } from "../src/docker.js";
import { CommandNotFoundError, type CommandResult } from "../src/exec.js";

function runnerWith(results: Record<string, CommandResult>) {
  const calls: string[][] = [];
  const run = (command: string, args: readonly string[]): Promise<CommandResult> => {
    calls.push([command, ...args]);
    const result = results[args[0] ?? ""];
    return Promise.resolve(result ?? { stdout: "", stderr: "", exitCode: 0 });
  };
  return { calls, docker: new CliDocker(run) };
}

describe("CliDocker", () => {
  it("detects missing Docker, missing permissions and a dead daemon", async () => {
    const missing = new CliDocker(() => Promise.reject(new CommandNotFoundError("docker")));
    expect(await missing.check()).toMatchObject({ ok: false, problem: "not_installed" });
    const denied = runnerWith({ version: { stdout: "", stderr: "permission denied while trying to connect", exitCode: 1 } });
    expect(await denied.docker.check()).toMatchObject({ ok: false, problem: "permission_denied" });
    const down = runnerWith({ version: { stdout: "", stderr: "Cannot connect to the Docker daemon", exitCode: 1 } });
    expect(await down.docker.check()).toMatchObject({ ok: false, problem: "daemon_unreachable" });
    const ok = runnerWith({ version: { stdout: "29.1.0\n", stderr: "", exitCode: 0 } });
    expect(await ok.docker.check()).toEqual({ ok: true, version: "29.1.0" });
  });

  it("inspect: \"does not exist\" is undefined, other errors are thrown", async () => {
    const missing = runnerWith({ inspect: { stdout: "", stderr: "Error: No such object: orca-runner-x", exitCode: 1 } });
    expect(await missing.docker.inspect("orca-runner-x")).toBeUndefined();
    const down = runnerWith({ inspect: { stdout: "", stderr: "error during connect: Get \"http://%2F%2F.%2Fpipe%2Fdocker_engine\": EOF", exitCode: 1 } });
    await expect(down.docker.inspect("orca-runner-x")).rejects.toThrow(/error during connect/);
  });

  it("builds docker run with read-only mounts, labels, init and healthcheck", async () => {
    const { calls, docker } = runnerWith({});
    await docker.start({
      name: "orca-runner-x",
      image: "orca-runner",
      labels: { "orca.managed": "true" },
      env: { A: "b" },
      mounts: [{ hostPath: "/home/ada/.claude", containerPath: "/orca/host-login/claude", readOnly: true }],
      user: "1000:1000",
      securityOpts: ["seccomp=unconfined"],
      healthCommand: "test -f /tmp/orca-ready",
    });
    const args = calls[0] ?? [];
    expect(args.slice(0, 3)).toEqual(["docker", "run", "--detach"]);
    expect(args).toContain("--init");
    expect(args).toContain("/home/ada/.claude:/orca/host-login/claude:ro");
    expect(args).toContain("orca.managed=true");
    expect(args).toContain("A=b");
    expect(args.join(" ")).toContain("--security-opt seccomp=unconfined");
    // Always: no additional privileges via setuid programs.
    expect(args.join(" ")).toContain("--security-opt no-new-privileges");
    expect(args.at(-1)).toBe("orca-runner");
  });

  it("sets no-new-privileges even without configured securityOpts, but only once", async () => {
    const { calls, docker } = runnerWith({});
    await docker.start({ name: "n", image: "i", labels: {}, env: {}, mounts: [], user: undefined, securityOpts: [], healthCommand: "true" });
    expect((calls[0] ?? []).filter((arg) => arg === "no-new-privileges")).toHaveLength(1);
    await docker.start({ name: "n", image: "i", labels: {}, env: {}, mounts: [], user: undefined, securityOpts: ["no-new-privileges"], healthCommand: "true" });
    expect((calls[1] ?? []).filter((arg) => arg === "no-new-privileges")).toHaveLength(1);
  });

  it("mounts named volumes like bind mounts", async () => {
    const { calls, docker } = runnerWith({});
    await docker.start({
      name: "n",
      image: "i",
      labels: {},
      env: {},
      mounts: [{ hostPath: "orca-mirror-x", containerPath: "/orca/mirror", readOnly: true }],
      user: undefined,
      securityOpts: [],
      healthCommand: "true",
    });
    expect(calls[0]).toContain("orca-mirror-x:/orca/mirror:ro");
  });

  it("removes volumes with docker volume rm --force and ignores an empty list", async () => {
    const { calls, docker } = runnerWith({});
    await docker.removeVolumes([]);
    expect(calls).toHaveLength(0);
    await docker.removeVolumes(["orca-mirror-x", "orca-work-x"]);
    expect(calls[0]).toEqual(["docker", "volume", "rm", "--force", "orca-mirror-x", "orca-work-x"]);
  });

  it("throws Docker's error text on a failed docker run", async () => {
    const { docker } = runnerWith({ run: { stdout: "", stderr: "name already in use", exitCode: 125 } });
    await expect(docker.start({ name: "n", image: "i", labels: {}, env: {}, mounts: [], user: undefined, securityOpts: [], healthCommand: "true" })).rejects.toThrow("name already in use");
  });
});

describe("CliDocker: Egress", () => {
  it("creates network, proxy and the connection to the default network in this order", async () => {
    const { calls, docker } = runnerWith({});
    await docker.startEgress({ runnerId: "r1", image: "orca-runner", allow: ["a.example.com"] });
    const steps = calls.map((call) => call.slice(1, 3).join(" "));
    // First remove leftovers, then network, proxy, connection.
    expect(steps).toEqual(["rm --force", "network rm", "network create", "run --detach", "network connect"]);
    expect(calls.at(-1)).toEqual(["docker", "network", "connect", "bridge", "orca-proxy-r1"]);
  });

  it("cleans up and throws if a step fails", async () => {
    const { calls, docker } = runnerWith({ run: { stdout: "", stderr: "boom", exitCode: 125 } });
    await expect(docker.startEgress({ runnerId: "r1", image: "orca-runner", allow: [] })).rejects.toThrow("boom");
    expect(calls.slice(-2).map((call) => call.slice(1, 3).join(" "))).toEqual(["rm --force", "network rm"]);
  });

  it("attaches the runner to the internal network with --network", async () => {
    const { calls, docker } = runnerWith({});
    await docker.start({ name: "orca-runner-x", image: "orca-runner", labels: {}, env: {}, mounts: [], user: undefined, securityOpts: [], healthCommand: "true", network: "orca-net-x" });
    const args = calls[0] ?? [];
    expect(args.slice(args.indexOf("--network"), args.indexOf("--network") + 2)).toEqual(["--network", "orca-net-x"]);
  });

  it("lists runner IDs from proxy containers and networks without duplicates", async () => {
    const { docker } = runnerWith({ ps: { stdout: "r1\nr2\n", stderr: "", exitCode: 0 }, network: { stdout: "r2\nr3\n", stderr: "", exitCode: 0 } });
    expect([...(await docker.listEgressRunnerIds())].sort()).toEqual(["r1", "r2", "r3"]);
  });

  it("reads the daemon's time and ignores nonsense", async () => {
    const ok = runnerWith({ info: { stdout: "2026-03-01T10:00:00.5+01:00\n", stderr: "", exitCode: 0 } });
    expect(await ok.docker.daemonTime()).toEqual(new Date("2026-03-01T09:00:00.500Z"));
    const bad = runnerWith({ info: { stdout: "?", stderr: "", exitCode: 0 } });
    expect(await bad.docker.daemonTime()).toBeUndefined();
  });
});

describe("parseInspect", () => {
  const base = (labels: Record<string, string>, state: object) => JSON.stringify({ Name: "/orca-runner-abc", Config: { Labels: labels }, State: state });

  it("reads name, labels, state, health and exit code", () => {
    expect(parseInspect(base({ "orca.runner-id": "abc" }, { Status: "running", ExitCode: 0, Health: { Status: "healthy" } }))).toEqual({
      name: "orca-runner-abc",
      runnerId: "abc",
      status: "running",
      health: "healthy",
      exitCode: 0,
      layout: undefined,
    });
    expect(parseInspect(base({ "orca.runner-id": "abc" }, { Status: "exited", ExitCode: 3 }))?.health).toBe("none");
    expect(parseInspect(base({ "orca.runner-id": "abc", "orca.layout": "2" }, { Status: "running", ExitCode: 0 }))?.layout).toBe("2");
  });

  it("ignores containers without a runner label and invalid outputs", () => {
    expect(parseInspect(base({}, { Status: "running", ExitCode: 0 }))).toBeUndefined();
    expect(parseInspect(JSON.stringify({ something: 1 }))).toBeUndefined();
  });
});
