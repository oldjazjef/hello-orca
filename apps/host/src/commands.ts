import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { cpus, hostname, totalmem } from "node:os";
import { join } from "node:path";
import type { HostCapability } from "@orca/protocol";
import { z } from "zod";
import { AUTO_DETECTED_CLIS, collectCapabilities, detectCliVersion, parseCapabilityOption, withConnectors } from "./capabilities.js";
import { ConnectorExecutor } from "./connector-executor.js";
import { FileBridge } from "./file-bridge.js";
import { AgentRelay } from "./agent-relay.js";
import { PullRequestBridge } from "./pull-request-bridge.js";
import { type ConnectionState, FatalHostError, HostClient, type StatusUpdate } from "./client.js";
import { ConfigStore, DEFAULT_RUNNER_IMAGE, type InstanceConfig, stateFileName } from "./config.js";
import { ChangeSetExecutor } from "./change-set-executor.js";
import { DockerExec } from "./container-exec.js";
import { CliDocker, type DockerAdapter, type DockerCheck } from "./docker.js";
import { DockerJobExecutor } from "./docker-job-executor.js";
import { DEFAULT_JOB_EXECUTOR_CONFIG } from "./job-config.js";
import { enrollHost, type FetchFn } from "./enroll.js";
import { CliError, errorText } from "./errors.js";
import { parseJoinLink } from "./link.js";
import { dockerLoginProcess, LoginFlowManager } from "./login-flow.js";
import { LoginStore } from "./login-store.js";
import { RunnerLoginSync } from "./login-sync.js";
import { credentialMounts, LoginStaging } from "./mounts.js";
import { DockerGitSidecar } from "./git-sidecar.js";
import { readHostIdentity } from "./git-identity.js";
import { PasswdMounts } from "./passwd.js";
import { runCommand as runProcess } from "./exec.js";
import { imageBuildCommand, type Logger, RunnerManager } from "./runner-manager.js";
import { readHostVersion } from "./version.js";

export interface Io {
  readonly out: (line: string) => void;
}

export interface CommandContext {
  readonly store: ConfigStore;
  readonly docker: DockerAdapter;
  readonly io: Io;
  readonly fetch?: FetchFn;
}

/** Translates a Docker check result into an understandable error message (FR-HOST-03a). */
export function dockerProblemMessage(check: Extract<DockerCheck, { ok: false }>): string {
  switch (check.problem) {
    case "not_installed":
      return "Docker was not found. hello-orca starts runners as Docker containers, so Docker is a prerequisite on every host. Please install Docker (https://docs.docker.com/get-docker/) and try again.";
    case "permission_denied":
      return "Access to Docker was denied. Please add the user to the \"docker\" group (sudo usermod -aG docker $USER, then sign in again) or use Docker Desktop.";
    case "daemon_unreachable":
      return `The Docker daemon is not responding. Please start Docker (open Docker Desktop or sudo systemctl start docker) and try again.${check.detail === "" ? "" : `\nDetails: ${check.detail}`}`;
  }
}

/** `orca-host join <link>`: check prerequisites, join, save the configuration (FR-SRV-07, FR-HOST-02/03). */
export async function joinCommand(
  context: CommandContext,
  options: { readonly link: string; readonly name: string | undefined; readonly capabilities: readonly string[]; readonly image: string | undefined; readonly securityOpts?: readonly string[] },
): Promise<void> {
  const { io } = context;
  const link = parseJoinLink(options.link);

  const docker = await context.docker.check();
  if (!docker.ok) {
    throw new CliError(dockerProblemMessage(docker));
  }
  io.out(`Docker ${docker.version} found.`);

  const custom: HostCapability[] = [];
  for (const value of options.capabilities) {
    const capability = parseCapabilityOption(value);
    if (capability === undefined) {
      throw new CliError(`Invalid capability "${value}". Allowed is name or name=version, e.g. gpu or comfyui=1.2 (lowercase letters, digits, dot, underscore, hyphen).`);
    }
    custom.push(capability);
  }
  for (const cli of AUTO_DETECTED_CLIS) {
    const version = await detectCliVersion(cli);
    io.out(version === undefined ? `${cli}: not found (capability will not be reported).` : `${cli}: version ${version} detected.`);
  }

  const image = options.image ?? DEFAULT_RUNNER_IMAGE;
  if (!(await context.docker.imageExists(image))) {
    io.out(`Note: the runner image "${image}" does not exist locally yet. Please build it: ${imageBuildCommand(image)}`);
  }

  const name = options.name ?? hostname();
  const enrolled = await enrollHost(link, name, context.fetch);
  const instance: InstanceConfig = {
    serverUrl: link.serverUrl,
    hostId: enrolled.hostId,
    hostToken: enrolled.hostToken,
    name,
    workspaceId: enrolled.workspaceId,
    capabilities: custom,
    runnerImage: image,
    runnerSecurityOpts: [...(options.securityOpts ?? [])],
    connectorRoots: [],
  };
  context.store.save(instance);
  io.out(`Host "${name}" joined ${link.serverUrl}. Configuration: ${context.store.filePath} (readable by you only).`);
  io.out("To connect: orca-host run");
}

const RuntimeState = z.object({
  pid: z.number().int(),
  connection: z.enum(["connecting", "connected", "disconnected", "stopped"]),
  detail: z.string().nullable(),
  since: z.string(),
  runners: z.array(z.object({ runnerId: z.string(), state: z.string() })),
});
type RuntimeState = z.infer<typeof RuntimeState>;

const CONNECTION_LABELS: Record<ConnectionState, string> = {
  connecting: "connecting …",
  connected: "connected",
  disconnected: "disconnected, retrying",
  stopped: "stopped",
};

export function timestampedLogger(out: (line: string) => void, now: () => Date = () => new Date()): Logger {
  const write = (level: string, message: string): void => {
    out(`${now().toISOString()} ${level} ${message}`);
  };
  return {
    info: (message) => {
      write("INFO ", message);
    },
    warn: (message) => {
      write("WARN ", message);
    },
    error: (message) => {
      write("ERROR", message);
    },
  };
}

/** `orca-host run`: connects and serves runner tasks until SIGINT/SIGTERM (FR-SRV-09). */
export async function runCommand(context: CommandContext, options: { readonly server: string | undefined }, signal: AbortSignal): Promise<void> {
  const instance = context.store.select(options.server);
  const docker = await context.docker.check();
  if (!docker.ok) {
    throw new CliError(dockerProblemMessage(docker));
  }
  const logger = timestampedLogger(context.io.out);
  const stateFile = join(context.store.dir, stateFileName(instance.serverUrl));
  // Tool channel of the jobs (FR-MCP-01): one folder per runner with the job sockets, mounted into the container.
  // Files (scratchpad) of the project: the jobs' tools run over HTTP against the server with the host token.
  const files = new FileBridge({ serverUrl: instance.serverUrl, hostId: instance.hostId, hostToken: instance.hostToken });
  // Pull requests of the agents (list, close): `gh` in the git sidecar, which is created further below.
  const gitSidecarRef: { current: DockerGitSidecar | undefined } = { current: undefined };
  const pullRequests = new PullRequestBridge({ git: () => gitSidecarRef.current });
  const agents = new AgentRelay({ runsDir: join(context.store.dir, "run"), logger, files, pullRequests });
  let latest: StatusUpdate = { state: "connecting", detail: undefined, at: new Date() };

  const writeState = (): void => {
    const state: RuntimeState = {
      pid: process.pid,
      connection: latest.state,
      detail: latest.detail ?? null,
      since: latest.at.toISOString(),
      runners: manager.reports().map((report) => ({ runnerId: report.runnerId, state: report.state })),
    };
    writeFileSync(stateFile, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  };

  // hello-orca's own sign-ins (Claude, Codex, GitHub): status, signing in from the web UI and fresh into every job.
  const runnerUser = typeof process.getuid === "function" && typeof process.getgid === "function" ? `${String(process.getuid())}:${String(process.getgid())}` : undefined;
  const loginStore = new LoginStore(join(context.store.dir, "agent-logins"));
  const loginFlows = new LoginFlowManager({ store: loginStore, processes: dockerLoginProcess({ image: instance.runnerImage, user: runnerUser }), logger });
  const jobExec = new DockerExec();
  // CLI logins (Claude, Codex) for the agent: only the allowed files, copied into a folder of their own (see mounts.ts).
  const loginStaging = new LoginStaging(join(context.store.dir, "host-login"));
  // Git, SSH and GitHub credentials: only in the git sidecar, never in the agent's container (see git-sidecar.ts).
  const passwd = new PasswdMounts({ dir: join(context.store.dir, "passwd"), image: instance.runnerImage, user: runnerUser, run: runProcess });
  const gitSidecar = new DockerGitSidecar({
    image: instance.runnerImage,
    user: runnerUser,
    securityOpts: instance.runnerSecurityOpts,
    credentials: () => credentialMounts(),
    extraMounts: async () => {
      const mount = await passwd.mount();
      return mount === undefined ? [] : [mount];
    },
    // The GitHub login signed in within hello-orca takes precedence over the login on the machine (gh configuration).
    ghHosts: () => (loginStore.source("github") === "orca" ? loginStore.secret("github") : undefined),
  });
  gitSidecarRef.current = gitSidecar;

  const clientRef: { current: HostClient | undefined } = { current: undefined };
  const executorRef: { current: DockerJobExecutor | undefined } = { current: undefined };
  const manager = new RunnerManager({
    docker: context.docker,
    image: instance.runnerImage,
    mounts: (runnerId) => {
      for (const problem of loginStaging.refresh()) {
        logger.warn(`CLI login not adopted (${problem}).`);
      }
      return [loginStaging.mount(), ...agents.mountsFor(runnerId)];
    },
    git: gitSidecar,
    identity: () => readHostIdentity(runProcess),
    passwd: () => passwd.mount(),
    user: runnerUser,
    securityOpts: instance.runnerSecurityOpts,
    logger,
    beforeStop: async (runnerId) => {
      await executorRef.current?.abandon(runnerId);
    },
    onRemoved: (runnerId) => {
      agents.removeRunner(runnerId);
    },
    onReport: (report) => {
      clientRef.current?.send({ type: "runnerStatus", ...report });
      writeState();
    },
  });
  const jobs = new DockerJobExecutor({
    exec: jobExec,
    git: gitSidecar,
    config: DEFAULT_JOB_EXECUTOR_CONFIG,
    logger,
    agents,
    logins: new RunnerLoginSync(loginStore, jobExec, logger, () => loginStaging.refresh()),
    egress: manager,
  });
  executorRef.current = jobs;
  const client = new HostClient({
    serverUrl: instance.serverUrl,
    hostId: instance.hostId,
    hostToken: instance.hostToken,
    version: readHostVersion(),
    manager,
    jobs,
    changeSets: new ChangeSetExecutor({ git: gitSidecar, logger }),
    agents,
    logins: { store: loginStore, flows: loginFlows },
    connectors: new ConnectorExecutor({
      docker: context.docker,
      image: instance.runnerImage,
      user: runnerUser,
      roots: instance.connectorRoots,
      realpath: (path) => {
        try {
          return realpathSync(path);
        } catch {
          return undefined;
        }
      },
      serverUrl: instance.serverUrl,
      hostId: instance.hostId,
      hostToken: instance.hostToken,
      logger,
    }),
    collectCapabilities: async () => withConnectors(await collectCapabilities(instance.capabilities)),
    resources: () => ({ cpus: Math.max(1, cpus().length), memoryMb: Math.max(1, Math.round(totalmem() / (1024 * 1024))) }),
    logger,
    onStatus: (update) => {
      const changed = update.state !== latest.state || update.detail !== latest.detail;
      latest = update;
      if (changed && update.detail !== undefined) {
        logger.info(`${CONNECTION_LABELS[update.state]}: ${update.detail}`);
      }
      writeState();
    },
  });

  clientRef.current = client;
  await manager.adoptExisting();
  logger.info(`Host "${instance.name}" is connecting to ${instance.serverUrl} (image ${instance.runnerImage}).`);
  const poller = setInterval(() => {
    manager.poll().catch((error: unknown) => {
      logger.error(`Runner reconciliation failed: ${errorText(error)}`);
    });
  }, 5000);
  try {
    await client.run(signal);
  } catch (error) {
    if (error instanceof FatalHostError) {
      throw new CliError(`Connection finally rejected: ${error.message}`);
    }
    throw error;
  } finally {
    clearInterval(poller);
    await loginFlows.stopAll();
    latest = { state: "stopped", detail: "Stopped.", at: new Date() };
    writeState();
  }
  logger.info("Stopped. Running runner containers remain and are adopted on the next start.");
}

function readRuntimeState(file: string): RuntimeState | undefined {
  if (!existsSync(file)) {
    return undefined;
  }
  try {
    const parsed = RuntimeState.safeParse(JSON.parse(readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** `orca-host status`: joined instances, connection state of a running `run` and Docker. */
export async function statusCommand(context: CommandContext): Promise<void> {
  const { io } = context;
  const docker = await context.docker.check();
  io.out(docker.ok ? `Docker: ready (version ${docker.version})` : `Docker: not available. ${dockerProblemMessage(docker)}`);
  const instances = context.store.instances();
  if (instances.length === 0) {
    io.out("Not joined to any instance yet. First: orca-host join <link>");
    return;
  }
  for (const instance of instances) {
    io.out(`\nInstance ${instance.serverUrl}`);
    io.out(`  Host: ${instance.name} (${instance.hostId})`);
    io.out(`  Runner-Image: ${instance.runnerImage}`);
    if (instance.runnerSecurityOpts.length > 0) {
      io.out(`  Runner --security-opt: ${instance.runnerSecurityOpts.join(", ")}`);
    }
    io.out(`  Connector folders: ${instance.connectorRoots.length === 0 ? "none (connectors read no folders of this host)" : instance.connectorRoots.join(", ")}`);
    io.out(`  Custom capabilities: ${instance.capabilities.length === 0 ? "none" : instance.capabilities.map((c) => (c.version === undefined ? c.name : `${c.name}=${c.version}`)).join(", ")}`);
    const state = readRuntimeState(join(context.store.dir, stateFileName(instance.serverUrl)));
    if (state === undefined || !processAlive(state.pid)) {
      io.out("  Daemon: not running (orca-host run)");
      continue;
    }
    io.out(`  Daemon: PID ${String(state.pid)}, ${CONNECTION_LABELS[state.connection]} since ${state.since}${state.detail === null ? "" : ` (${state.detail})`}`);
    io.out(`  Runner: ${state.runners.length === 0 ? "none" : state.runners.map((r) => `${r.runnerId} (${r.state})`).join(", ")}`);
  }
}

export function defaultContext(): CommandContext {
  return { store: new ConfigStore(), docker: new CliDocker(), io: { out: (line) => { console.log(line); } } };
}
