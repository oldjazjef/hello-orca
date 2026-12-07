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
  it("erkennt fehlendes Docker, fehlende Rechte und einen toten Daemon", async () => {
    const missing = new CliDocker(() => Promise.reject(new CommandNotFoundError("docker")));
    expect(await missing.check()).toMatchObject({ ok: false, problem: "not_installed" });
    const denied = runnerWith({ version: { stdout: "", stderr: "permission denied while trying to connect", exitCode: 1 } });
    expect(await denied.docker.check()).toMatchObject({ ok: false, problem: "permission_denied" });
    const down = runnerWith({ version: { stdout: "", stderr: "Cannot connect to the Docker daemon", exitCode: 1 } });
    expect(await down.docker.check()).toMatchObject({ ok: false, problem: "daemon_unreachable" });
    const ok = runnerWith({ version: { stdout: "29.1.0\n", stderr: "", exitCode: 0 } });
    expect(await ok.docker.check()).toEqual({ ok: true, version: "29.1.0" });
  });

  it("inspect: «gibt es nicht» ist undefined, andere Fehler werden geworfen", async () => {
    const missing = runnerWith({ inspect: { stdout: "", stderr: "Error: No such object: orca-runner-x", exitCode: 1 } });
    expect(await missing.docker.inspect("orca-runner-x")).toBeUndefined();
    const down = runnerWith({ inspect: { stdout: "", stderr: "error during connect: Get \"http://%2F%2F.%2Fpipe%2Fdocker_engine\": EOF", exitCode: 1 } });
    await expect(down.docker.inspect("orca-runner-x")).rejects.toThrow(/error during connect/);
  });

  it("baut docker run mit read-only Mounts, Labels, init und Healthcheck", async () => {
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
    expect(args.at(-1)).toBe("orca-runner");
  });

  it("wirft bei fehlgeschlagenem docker run den Fehlertext von Docker", async () => {
    const { docker } = runnerWith({ run: { stdout: "", stderr: "name already in use", exitCode: 125 } });
    await expect(docker.start({ name: "n", image: "i", labels: {}, env: {}, mounts: [], user: undefined, securityOpts: [], healthCommand: "true" })).rejects.toThrow("name already in use");
  });
});

describe("parseInspect", () => {
  const base = (labels: Record<string, string>, state: object) => JSON.stringify({ Name: "/orca-runner-abc", Config: { Labels: labels }, State: state });

  it("liest Name, Labels, Zustand, Health und Exit-Code", () => {
    expect(parseInspect(base({ "orca.runner-id": "abc" }, { Status: "running", ExitCode: 0, Health: { Status: "healthy" } }))).toEqual({
      name: "orca-runner-abc",
      runnerId: "abc",
      status: "running",
      health: "healthy",
      exitCode: 0,
    });
    expect(parseInspect(base({ "orca.runner-id": "abc" }, { Status: "exited", ExitCode: 3 }))?.health).toBe("none");
  });

  it("ignoriert Container ohne Runner-Label und ungültige Ausgaben", () => {
    expect(parseInspect(base({}, { Status: "running", ExitCode: 0 }))).toBeUndefined();
    expect(parseInspect(JSON.stringify({ irgendwas: 1 }))).toBeUndefined();
  });
});
