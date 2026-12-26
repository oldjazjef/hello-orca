import type { StartRunnerMessage } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { RunnerManager } from "../src/runner-manager.js";
import { FakeGit } from "./fakes-job.js";
import { collectReports, FakeDocker, PROJECT, RUNNER_A, RUNNER_B, RUNNER_C, silentLogger } from "./fakes.js";

function start(
  runnerId: string,
  repositories: StartRunnerMessage["repositories"] = [{ alias: "hello", url: "https://github.com/octocat/Hello-World.git", defaultBranch: "master" }],
  network: StartRunnerMessage["network"] = { mode: "open" },
): StartRunnerMessage {
  return { type: "startRunner", runnerId, projectId: PROJECT, repositories, network };
}

function setup(maxRunners = 2, git = new FakeGit()) {
  const docker = new FakeDocker();
  const sink = collectReports();
  const removed: string[] = [];
  const manager = new RunnerManager({
    docker,
    image: "orca-runner",
    mounts: () => [{ hostPath: "/home/ada/.orca/host-login", containerPath: "/orca/host-login", readOnly: true }],
    git,
    identity: () => Promise.resolve({ name: "Ada Lovelace", email: "ada@example.com" }),
    user: "1000:1000",
    logger: silentLogger(),
    onReport: sink.onReport,
    onRemoved: (runnerId) => {
      removed.push(runnerId);
    },
    maxRunners,
  });
  return { docker, git, manager, reports: sink.reports, removed };
}

describe("RunnerManager", () => {
  it("starts a container with name, labels, repositories and read-only logins", async () => {
    const { docker, manager, reports } = setup();
    await manager.handleStart(start(RUNNER_A));
    const [spec] = docker.started;
    expect(spec).toMatchObject({
      name: `orca-runner-${RUNNER_A}`,
      image: "orca-runner",
      user: "1000:1000",
      labels: { "orca.managed": "true", "orca.runner-id": RUNNER_A, "orca.project-id": PROJECT, "orca.layout": "3", "orca.egress": "open" },
      mounts: [
        { containerPath: "/orca/host-login", readOnly: true },
        { hostPath: `orca-mirror-${RUNNER_A}`, containerPath: "/orca/mirror", readOnly: true },
        { hostPath: `orca-project-${RUNNER_A}`, containerPath: "/project", readOnly: false },
        { hostPath: `orca-work-${RUNNER_A}`, containerPath: "/work", readOnly: false },
      ],
    });
    // The agent does not get the remote's address (it clones from the mirror).
    expect(JSON.parse(spec?.env["ORCA_REPOSITORIES"] ?? "null")).toEqual([{ alias: "hello", defaultBranch: "master" }]);
    // Commit identity as environment instead of .gitconfig.
    expect(spec?.env).toMatchObject({
      GIT_AUTHOR_NAME: "Ada Lovelace",
      GIT_AUTHOR_EMAIL: "ada@example.com",
      GIT_COMMITTER_NAME: "Ada Lovelace",
      GIT_COMMITTER_EMAIL: "ada@example.com",
    });
    expect(reports).toEqual([{ runnerId: RUNNER_A, state: "starting" }]);
  });

  it("creates the mirror in the git sidecar before the agent's container starts", async () => {
    const { docker, git, manager } = setup();
    await manager.handleStart(start(RUNNER_A));
    expect(git.calls).toEqual([{ runnerId: RUNNER_A, argv: ["mirror-sync", "hello", "https://github.com/octocat/Hello-World.git", "master"] }]);
    expect(docker.started).toHaveLength(1);
  });

  it("starts no container and cleans up the volumes if the mirror is not created", async () => {
    const { docker, manager, reports } = setup(2, new FakeGit(() => ({ exitCode: 128, stderr: "fatal: Authentication failed" })));
    await manager.handleStart(start(RUNNER_A));
    expect(docker.started).toHaveLength(0);
    expect(reports.at(-1)).toMatchObject({ runnerId: RUNNER_A, state: "failed" });
    expect(reports.at(-1)?.error).toContain("Authentication failed");
    expect(docker.removedVolumes).toEqual([`orca-mirror-${RUNNER_A}`, `orca-project-${RUNNER_A}`, `orca-work-${RUNNER_A}`]);
  });

  it("uses a neutral identity without git configuration on the host", async () => {
    const docker = new FakeDocker();
    const manager = new RunnerManager({ docker, image: "orca-runner", mounts: () => [], git: new FakeGit(), user: undefined, logger: silentLogger(), onReport: () => undefined });
    await manager.handleStart(start(RUNNER_A));
    expect(docker.started[0]?.env["GIT_AUTHOR_NAME"]).toBe("hello-orca");
    expect(docker.started[0]?.env["GIT_COMMITTER_EMAIL"]).toBe("noreply@hello-orca.invalid");
  });

  it("reports running only once the healthcheck (repositories cloned) is green", async () => {
    const { docker, manager, reports } = setup();
    await manager.handleStart(start(RUNNER_A));
    await manager.poll();
    expect(reports).toHaveLength(1);
    docker.setContainer(`orca-runner-${RUNNER_A}`, { health: "healthy" });
    await manager.poll();
    expect(reports.at(-1)).toEqual({ runnerId: RUNNER_A, state: "running" });
    await manager.poll();
    expect(reports).toHaveLength(2); // no duplicate reports
  });

  it("does not report a runner as stopped as long as docker run is still running", async () => {
    const { docker, manager, reports } = setup();
    let release = (): void => undefined;
    docker.startGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const starting = manager.handleStart(start(RUNNER_A));
    await manager.poll(); // the container does not exist yet
    release();
    await starting;
    await manager.poll();
    expect(reports).toEqual([{ runnerId: RUNNER_A, state: "starting" }]);
    docker.setContainer(`orca-runner-${RUNNER_A}`, { health: "healthy" });
    await manager.poll();
    expect(reports.at(-1)).toEqual({ runnerId: RUNNER_A, state: "running" });
  });

  it("keeps the state if Docker does not respond on reconciliation", async () => {
    const { docker, manager, reports } = setup();
    await manager.handleStart(start(RUNNER_A));
    docker.inspectError = "error during connect: context deadline exceeded";
    await manager.poll();
    expect(reports).toEqual([{ runnerId: RUNNER_A, state: "starting" }]);
  });

  it("enforces the local limit and reports failed", async () => {
    const { docker, manager, reports } = setup(1);
    await manager.handleStart(start(RUNNER_A));
    await manager.handleStart(start(RUNNER_B));
    expect(docker.started).toHaveLength(1);
    expect(reports.at(-1)).toMatchObject({ runnerId: RUNNER_B, state: "failed" });
    expect(reports.at(-1)?.error).toContain("limit of 1");
    manager.applySettings({ maxRunners: 2, paused: false });
    await manager.handleStart(start(RUNNER_C));
    expect(docker.started).toHaveLength(2);
  });

  it("starts nothing while the host is paused", async () => {
    const { docker, manager, reports } = setup();
    manager.applySettings({ maxRunners: 2, paused: true });
    await manager.handleStart(start(RUNNER_A));
    expect(docker.started).toHaveLength(0);
    expect(reports.at(-1)).toMatchObject({ state: "failed", error: "The host is paused." });
  });

  it("is idempotent if startRunner is delivered twice", async () => {
    const { docker, manager } = setup();
    await manager.handleStart(start(RUNNER_A));
    await manager.handleStart(start(RUNNER_A));
    expect(docker.started).toHaveLength(1);
  });

  it("reports failed on a missing image, Docker error and unsafe URLs", async () => {
    const { docker, manager, reports } = setup(5);
    docker.imagePresent = false;
    await manager.handleStart(start(RUNNER_A));
    expect(reports.at(-1)?.error).toContain("docker build -f images/runner/Dockerfile -t orca-runner .");
    docker.imagePresent = true;
    docker.startError = "port in use";
    await manager.handleStart(start(RUNNER_B));
    expect(reports.at(-1)).toMatchObject({ runnerId: RUNNER_B, state: "failed", error: "port in use" });
    docker.startError = undefined;
    await manager.handleStart(start(RUNNER_C, [{ alias: "x", url: "--upload-pack=evil", defaultBranch: "main" }]));
    expect(reports.at(-1)).toMatchObject({ runnerId: RUNNER_C, state: "failed" });
    expect(docker.started).toHaveLength(0);
  });

  it("stops and removes the container, cleans up the host folders and reports stopped", async () => {
    const { docker, manager, reports, removed } = setup();
    await manager.handleStart(start(RUNNER_A));
    await manager.handleStop(RUNNER_A);
    expect(docker.removed).toEqual([`orca-runner-${RUNNER_A}`]);
    // With the runner its volumes disappear (mirror, clones, worktrees).
    expect(docker.removedVolumes).toEqual([`orca-mirror-${RUNNER_A}`, `orca-project-${RUNNER_A}`, `orca-work-${RUNNER_A}`]);
    expect(removed).toEqual([RUNNER_A]);
    expect(reports.at(-1)).toEqual({ runnerId: RUNNER_A, state: "stopped" });
    expect(manager.activeCount()).toBe(0);
    manager.pruneTerminal();
    expect(manager.reports()).toEqual([]);
  });

  it("reports finished containers: exit 0 as stopped, otherwise failed with a log excerpt", async () => {
    const { docker, manager, reports } = setup(5);
    await manager.handleStart(start(RUNNER_A));
    await manager.handleStart(start(RUNNER_B));
    docker.setContainer(`orca-runner-${RUNNER_A}`, { status: "exited", exitCode: 0 });
    docker.setContainer(`orca-runner-${RUNNER_B}`, { status: "exited", exitCode: 128 });
    docker.logs = "fatal: repository not found";
    await manager.poll();
    expect(reports.find((r) => r.runnerId === RUNNER_A && r.state === "stopped")).toBeDefined();
    const failed = reports.find((r) => r.runnerId === RUNNER_B && r.state === "failed");
    expect(failed?.error).toContain("code 128");
    expect(failed?.error).toContain("repository not found");
  });

  it("reports stopped if the container has disappeared", async () => {
    const { docker, manager, reports } = setup();
    await manager.handleStart(start(RUNNER_A));
    docker.containers.clear();
    await manager.poll();
    expect(reports.at(-1)).toEqual({ runnerId: RUNNER_A, state: "stopped" });
  });

  it("adopts existing containers on daemon start and cleans up finished ones together with volumes", async () => {
    const { docker, manager } = setup();
    docker.containers.set(`orca-runner-${RUNNER_A}`, { name: `orca-runner-${RUNNER_A}`, runnerId: RUNNER_A, status: "running", health: "healthy", exitCode: 0, layout: "3", egress: "open" });
    docker.containers.set(`orca-runner-${RUNNER_B}`, { name: `orca-runner-${RUNNER_B}`, runnerId: RUNNER_B, status: "exited", health: "none", exitCode: 1, layout: "3", egress: "open", projectId: PROJECT, repositories: "[]" });
    await manager.adoptExisting();
    expect(manager.reports()).toEqual([{ runnerId: RUNNER_A, state: "running" }]);
    expect(docker.removed).toEqual([`orca-runner-${RUNNER_B}`]);
    expect(docker.removedVolumes).toContain(`orca-mirror-${RUNNER_B}`);
  });

  it("does not adopt containers from an older version (credentials in the container) but removes them", async () => {
    const { docker, manager } = setup();
    docker.containers.set(`orca-runner-${RUNNER_A}`, { name: `orca-runner-${RUNNER_A}`, runnerId: RUNNER_A, status: "running", health: "healthy", exitCode: 0, layout: undefined, egress: undefined });
    await manager.adoptExisting();
    expect(manager.reports()).toEqual([]);
    expect(docker.removed).toEqual([`orca-runner-${RUNNER_A}`]);
  });

  it("does not adopt containers from layout 2 (open network): they are removed so that the allowlist applies", async () => {
    const { docker, manager } = setup();
    docker.containers.set(`orca-runner-${RUNNER_A}`, { name: `orca-runner-${RUNNER_A}`, runnerId: RUNNER_A, status: "running", health: "healthy", exitCode: 0, layout: "2", egress: undefined });
    await manager.adoptExisting();
    expect(manager.reports()).toEqual([]);
    expect(docker.removed).toEqual([`orca-runner-${RUNNER_A}`]);
    expect(docker.egressRemoved).toContain(RUNNER_A);
  });
});

describe("RunnerManager: network allowlist", () => {
  const allowlist: StartRunnerMessage["network"] = { mode: "allowlist", allow: ["api.anthropic.com", "*.example.org"] };

  it("starts the proxy before the runner and attaches the runner only to the internal network, with proxy environment", async () => {
    const { docker, manager } = setup();
    await manager.handleStart(start(RUNNER_A, [], allowlist));
    expect(docker.egress.get(RUNNER_A)).toEqual({ allow: ["api.anthropic.com", "*.example.org"], image: "orca-runner" });
    const [spec] = docker.started;
    expect(spec?.network).toBe(`orca-net-${RUNNER_A}`);
    expect(spec?.labels).toMatchObject({ "orca.egress": "allowlist", "orca.layout": "3" });
    const proxy = `http://orca-proxy-${RUNNER_A}:3128`;
    expect(spec?.env).toMatchObject({ HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy, NO_PROXY: "localhost,127.0.0.1" });
    expect(manager.proxyUrlOf(RUNNER_A)).toBe(proxy);
  });

  it("leaves the network unchanged in open mode: no proxy, no proxy environment, default network", async () => {
    const { docker, manager } = setup();
    await manager.handleStart(start(RUNNER_A, [], { mode: "open" }));
    expect(docker.egress.size).toBe(0);
    expect(docker.started[0]?.network).toBeUndefined();
    expect(Object.keys(docker.started[0]?.env ?? {}).filter((key) => /proxy/i.test(key))).toEqual([]);
    expect(manager.proxyUrlOf(RUNNER_A)).toBeUndefined();
  });

  it("cleans up proxy and network if the start fails, and does not start the runner without a proxy", async () => {
    const { docker, manager, reports } = setup();
    docker.egressError = "network create failed";
    await manager.handleStart(start(RUNNER_A, [], allowlist));
    expect(docker.started).toHaveLength(0);
    expect(reports.at(-1)).toMatchObject({ state: "failed" });
    expect(docker.egressRemoved).toContain(RUNNER_A);
    expect(manager.proxyUrlOf(RUNNER_A)).toBeUndefined();
  });

  it("removes the runner first on stopping, then proxy and network", async () => {
    const { docker, manager } = setup();
    await manager.handleStart(start(RUNNER_A, [], allowlist));
    await manager.handleStop(RUNNER_A);
    expect(docker.removed).toEqual([`orca-runner-${RUNNER_A}`]);
    expect(docker.egress.size).toBe(0);
    expect(manager.proxyUrlOf(RUNNER_A)).toBeUndefined();
  });

  it("cleans up the proxy if the container disappears or ends with an error", async () => {
    const { docker, manager } = setup();
    await manager.handleStart(start(RUNNER_A, [], allowlist));
    docker.containers.delete(`orca-runner-${RUNNER_A}`);
    await manager.poll();
    expect(docker.egress.size).toBe(0);

    await manager.handleStart(start(RUNNER_B, [], allowlist));
    docker.setContainer(`orca-runner-${RUNNER_B}`, { status: "exited", exitCode: 1 });
    await manager.poll();
    expect(docker.egress.size).toBe(0);
  });

  it("adopts runners together with the running proxy on daemon restart and cleans up orphaned proxies and networks", async () => {
    const { docker, manager } = setup(3);
    docker.containers.set(`orca-runner-${RUNNER_A}`, { name: `orca-runner-${RUNNER_A}`, runnerId: RUNNER_A, status: "running", health: "healthy", exitCode: 0, layout: "3", egress: "allowlist" });
    docker.containers.set(`orca-proxy-${RUNNER_A}`, { name: `orca-proxy-${RUNNER_A}`, runnerId: RUNNER_A, status: "running", health: "none", exitCode: 0, layout: undefined, egress: undefined });
    docker.egress.set(RUNNER_A, { allow: [], image: "orca-runner" });
    docker.egressLeftovers.add(RUNNER_C); // network without a runner
    await manager.adoptExisting();
    expect(manager.reports()).toEqual([{ runnerId: RUNNER_A, state: "running" }]);
    expect(manager.proxyUrlOf(RUNNER_A)).toBe(`http://orca-proxy-${RUNNER_A}:3128`);
    expect(docker.egressRemoved).toEqual([RUNNER_C]);
  });

  it("does not adopt an allowlist runner whose proxy is no longer running", async () => {
    const { docker, manager } = setup();
    docker.containers.set(`orca-runner-${RUNNER_A}`, { name: `orca-runner-${RUNNER_A}`, runnerId: RUNNER_A, status: "running", health: "healthy", exitCode: 0, layout: "3", egress: "allowlist" });
    await manager.adoptExisting();
    expect(manager.reports()).toEqual([]);
    expect(docker.removed).toEqual([`orca-runner-${RUNNER_A}`]);
  });

  it("reads blocked hosts since the timestamp from the proxy log (daemon clock)", async () => {
    const { docker, manager } = setup();
    await manager.handleStart(start(RUNNER_A, [], allowlist));
    docker.proxyLogs = [
      '{"ts":"t","event":"allow","method":"CONNECT","host":"api.anthropic.com","port":443}',
      '{"ts":"t","event":"deny","method":"CONNECT","host":"evil.example.net","port":443,"reason":"not_allowed"}',
      '{"ts":"t","event":"deny","method":"GET","host":"evil.example.net","port":80,"reason":"not_allowed"}',
      "no json",
    ].join("\n");
    const mark = await manager.mark(RUNNER_A);
    expect(mark).toEqual(new Date("2026-01-01T00:00:00Z"));
    expect(await manager.deniedSince(RUNNER_A, mark ?? new Date())).toEqual([{ host: "evil.example.net", count: 2, allowable: true }]);
    expect(docker.logQueries).toEqual([{ name: `orca-proxy-${RUNNER_A}`, since: new Date("2026-01-01T00:00:00Z") }]);
    // Ohne Proxy gibt es nichts zu lesen.
    expect(await manager.mark(RUNNER_B)).toBeUndefined();
    expect(await manager.deniedSince(RUNNER_B, new Date())).toEqual([]);
  });

  it("saves unpublished work before it removes the volumes", async () => {
    const { docker, git, manager } = setup();
    await manager.handleStart(start(RUNNER_A));
    await manager.handleStop(RUNNER_A);
    expect(git.calls.at(-1)).toEqual({ runnerId: RUNNER_A, argv: ["rescue", "hello", "https://github.com/octocat/Hello-World.git", PROJECT.slice(0, 8)] });
    expect(docker.removedVolumes).toContain(`orca-project-${RUNNER_A}`);
  });

  it("keeps the volumes if the work cannot be saved", async () => {
    const git = new FakeGit((argv) => (argv[0] === "rescue" ? { exitCode: 1, stderr: "remote unreachable" } : {}));
    const { docker, manager, reports } = setup(2, git);
    await manager.handleStart(start(RUNNER_A));
    await manager.handleStop(RUNNER_A);
    expect(reports.at(-1)).toEqual({ runnerId: RUNNER_A, state: "stopped" });
    expect(docker.removedVolumes).toEqual([]);
  });

  it("saves to the repositories from the container labels after a restart of the daemon", async () => {
    const first = setup();
    await first.manager.handleStart(start(RUNNER_A));
    const git = new FakeGit();
    const restarted = new RunnerManager({ docker: first.docker, image: "orca-runner", mounts: () => [], git, user: undefined, logger: silentLogger(), onReport: () => undefined });
    await restarted.adoptExisting();
    await restarted.handleStop(RUNNER_A);
    expect(git.calls.map((call) => call.argv[0])).toEqual(["rescue"]);
    expect(first.docker.removedVolumes).toContain(`orca-work-${RUNNER_A}`);
  });
});
