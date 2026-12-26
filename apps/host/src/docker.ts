import type { RunnerLimits } from "@orca/protocol";
import { z } from "zod";
import { CommandNotFoundError, type CommandRunner, runCommand } from "./exec.js";

/** Label by which `orca-host` recognizes its runner containers. */
export const LABEL_MANAGED = "orca.managed";
export const LABEL_RUNNER_ID = "orca.runner-id";
export const LABEL_PROJECT_ID = "orca.project-id";
/**
 * Label with the version of a runner's layout. From `RUNNER_LAYOUT` on, the agent's container has no git, SSH or
 * GitHub credentials (they live only in the git sidecar). Older containers do not carry the label and are not adopted
 * at start but removed.
 */
export const LABEL_LAYOUT = "orca.layout";
export const RUNNER_LAYOUT = "3";
/**
 * Label on the runner container: network mode (`allowlist` = only via the egress proxy, `open`). Layout 3 separates runners with
 * an enforced network allowlist (internal Docker network plus proxy) from layout 2 runners with an open network,
 * which are not adopted.
 */
export const LABEL_EGRESS = "orca.egress";
/** Label on the runner container: JSON with alias and URL of the repositories (see `ContainerInfo.repositories`). */
export const LABEL_REPOSITORIES = "orca.repositories";
/** Label on egress proxy containers and networks; the runner ID is in `orca.runner-id`. These containers never carry `orca.managed`. */
export const LABEL_EGRESS_PROXY = "orca.egress-proxy";
export const LABEL_EGRESS_NETWORK = "orca.egress-network";

/** Port on which the egress proxy listens in the internal network. */
export const EGRESS_PROXY_PORT = 3128;
/** Start of the proxy in the runner image (apps/egress-proxy, see images/runner/Dockerfile). */
export const EGRESS_PROXY_ENTRYPOINT = "node";
export const EGRESS_PROXY_SCRIPT = "/opt/orca/egress-proxy/dist/index.js";

export function egressNetworkName(runnerId: string): string {
  return `orca-net-${runnerId}`;
}

export function egressProxyName(runnerId: string): string {
  return `orca-proxy-${runnerId}`;
}

/** Address of the proxy for the runner: the container name, which Docker resolves in the user-defined network. */
export function egressProxyUrl(runnerId: string): string {
  return `http://${egressProxyName(runnerId)}:${String(EGRESS_PROXY_PORT)}`;
}

/**
 * Environment of the runner for the proxy: all common spellings, `localhost` stays direct. Node's own `fetch` ignores these
 * variables unless `NODE_USE_ENV_PROXY=1` (Node 22.21+); without it Corepack cannot download pnpm or yarn (`EAI_AGAIN`).
 */
export function proxyEnv(proxyUrl: string): Record<string, string> {
  return {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    NO_PROXY: "localhost,127.0.0.1",
    no_proxy: "localhost,127.0.0.1",
    NODE_USE_ENV_PROXY: "1",
  };
}

/** Egress proxy of a runner: own container in the runner's internal network and in the default network (only it has a way out). */
export interface EgressSpec {
  readonly runnerId: string;
  readonly image: string;
  /** Allowed hosts (names and `*.suffix`). */
  readonly allow: readonly string[];
}

/** Arguments for `docker network create` of a runner's internal network (without a way out). */
export function egressNetworkArgs(runnerId: string): string[] {
  return ["network", "create", "--internal", "--label", `${LABEL_EGRESS_NETWORK}=true`, "--label", `${LABEL_RUNNER_ID}=${runnerId}`, egressNetworkName(runnerId)];
}

/** Arguments for `docker run` of the egress proxy: hardened and small; the connection to the default network follows via `docker network connect`. */
export function egressProxyArgs(spec: EgressSpec): string[] {
  return [
    "run",
    "--detach",
    "--init",
    "--name",
    egressProxyName(spec.runnerId),
    "--network",
    egressNetworkName(spec.runnerId),
    "--label",
    `${LABEL_EGRESS_PROXY}=true`,
    "--label",
    `${LABEL_RUNNER_ID}=${spec.runnerId}`,
    "--entrypoint",
    EGRESS_PROXY_ENTRYPOINT,
    "--no-healthcheck",
    "--cap-drop",
    "ALL",
    "--security-opt",
    NO_NEW_PRIVILEGES,
    "--read-only",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=16m",
    "--memory",
    "128m",
    "--memory-swap",
    "128m",
    "--pids-limit",
    "128",
    "--env",
    `ORCA_EGRESS_ALLOW=${JSON.stringify(spec.allow)}`,
    "--env",
    `ORCA_EGRESS_PORT=${String(EGRESS_PROXY_PORT)}`,
    spec.image,
    EGRESS_PROXY_SCRIPT,
  ];
}

/** Docker volumes of a runner: mirror of the repositories, the agent's clones (`/project`) and worktrees (`/work`). */
export interface RunnerVolumes {
  readonly mirror: string;
  readonly project: string;
  readonly work: string;
}

export function runnerVolumes(runnerId: string): RunnerVolumes {
  return { mirror: `orca-mirror-${runnerId}`, project: `orca-project-${runnerId}`, work: `orca-work-${runnerId}` };
}

/** Always set: a process in the container cannot gain privileges via setuid programs (in addition to `securityOpts`). */
export const NO_NEW_PRIVILEGES = "no-new-privileges";

/** All `--security-opt` of a container: `no-new-privileges` plus the configured values (without duplicates). */
export function securityOptArgs(securityOpts: readonly string[]): string[] {
  const all = securityOpts.includes(NO_NEW_PRIVILEGES) ? securityOpts : [NO_NEW_PRIVILEGES, ...securityOpts];
  return all.flatMap((option) => ["--security-opt", option]);
}

/** Bind mount of a host path or mount of a named Docker volume (then the volume name is in `hostPath`). */
export interface BindMount {
  readonly hostPath: string;
  readonly containerPath: string;
  readonly readOnly: boolean;
}

export interface ContainerSpec {
  readonly name: string;
  readonly image: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly env: Readonly<Record<string, string>>;
  readonly mounts: readonly BindMount[];
  /** `uid:gid` so that mounted logins are readable even with restrictive permissions; `undefined` on Windows. */
  readonly user: string | undefined;
  /** Values for `--security-opt` (e.g. `seccomp=unconfined`); empty means Docker default. */
  readonly securityOpts: readonly string[];
  /** Shell command that ends successfully as soon as the runner is ready (repositories cloned). */
  readonly healthCommand: string;
  /** Limits of the container ("Sandbox" plugin); empty = unlimited. */
  readonly limits?: RunnerLimits | undefined;
  /** Docker network the container is attached to (`--network`); without it the default network. */
  readonly network?: string | undefined;
}

/** Docker options for a container's limits (`docker run` and `docker update`). Memory and swap equal so that the limit is hard. */
export function limitArgs(limits: RunnerLimits | undefined): string[] {
  if (limits === undefined) {
    return [];
  }
  return [
    ...(limits.cpus === undefined ? [] : ["--cpus", String(limits.cpus)]),
    ...(limits.memoryMb === undefined ? [] : ["--memory", `${String(limits.memoryMb)}m`, "--memory-swap", `${String(limits.memoryMb)}m`]),
    ...(limits.pidsLimit === undefined ? [] : ["--pids-limit", String(limits.pidsLimit)]),
  ];
}

export type DockerCheck =
  | { readonly ok: true; readonly version: string }
  | { readonly ok: false; readonly problem: "not_installed" | "permission_denied" | "daemon_unreachable"; readonly detail: string };

export interface ContainerInfo {
  readonly name: string;
  readonly runnerId: string;
  /** Docker state: `running`, `exited`, `created`, … */
  readonly status: string;
  /** Result of the healthcheck (`healthy`, `starting`, `unhealthy`) or `none`. */
  readonly health: string;
  readonly exitCode: number;
  /** Value of the label `orca.layout`; `undefined` for containers from older versions (with credentials in the container). */
  readonly layout: string | undefined;
  /** Value of the label `orca.egress` (`allowlist` or `open`); `undefined` for containers from older versions. */
  readonly egress: string | undefined;
  /** Label `orca.project-id`. */
  readonly projectId?: string | undefined;
  /** Label `orca.repositories`: JSON of alias and URL, needed to save work before the volumes are removed. */
  readonly repositories?: string | undefined;
}

/** Narrow interface to Docker; the production implementation calls the `docker` CLI, tests use a fake. */
export interface DockerAdapter {
  check(): Promise<DockerCheck>;
  imageExists(image: string): Promise<boolean>;
  start(spec: ContainerSpec): Promise<void>;
  /** Changes the limits of a running container; missing limits are lifted. */
  updateLimits(name: string, limits: RunnerLimits): Promise<void>;
  /** `undefined` if the container does not exist; other errors from Docker are thrown. */
  inspect(name: string): Promise<ContainerInfo | undefined>;
  /** All containers created by `orca-host` (including finished ones). */
  listManaged(): Promise<readonly ContainerInfo[]>;
  /** Stops and removes the container; a non-existent container is not an error. */
  stopAndRemove(name: string): Promise<void>;
  /** Removes Docker volumes; non-existent ones are not an error. */
  removeVolumes(names: readonly string[]): Promise<void>;
  logsTail(name: string, lines: number): Promise<string>;
  /** Output of a container since `since` (standard output and error output). */
  logsSince(name: string, since: Date): Promise<string>;
  /** Time of the Docker daemon (can differ from the host's, e.g. in Docker Desktop's VM); `undefined` if not queryable. */
  daemonTime(): Promise<Date | undefined>;
  /** Creates the network and proxy container of a runner (see `EgressSpec`); cleans up after itself on an error. */
  startEgress(spec: EgressSpec): Promise<void>;
  /** Removes the proxy container and network of a runner; non-existent is not an error. */
  removeEgress(runnerId: string): Promise<void>;
  /** Runner IDs for which a proxy container or egress network still exists. */
  listEgressRunnerIds(): Promise<readonly string[]>;
}

const InspectOutput = z.object({
  Name: z.string(),
  Config: z.object({ Labels: z.record(z.string(), z.string()).nullable() }),
  State: z.object({
    Status: z.string(),
    ExitCode: z.number(),
    Health: z.object({ Status: z.string() }).optional(),
  }),
});

/**
 * `DockerAdapter` via the `docker` CLI (`child_process.execFile`, without a shell).
 *
 * Deliberately no `dockerode`: the CLI is present on every host anyway (prerequisite FR-HOST-03a), respects
 * `DOCKER_HOST`, Docker contexts and rootless setups as the user has set them up, and needs neither
 * additional dependencies nor type definitions. The outputs are parsed with Zod, there are no type assertions.
 */
export class CliDocker implements DockerAdapter {
  constructor(private readonly run: CommandRunner = runCommand) {}

  async check(): Promise<DockerCheck> {
    try {
      const result = await this.run("docker", ["version", "--format", "{{.Server.Version}}"], { timeoutMs: 15_000 });
      if (result.exitCode === 0) {
        return { ok: true, version: result.stdout.trim() };
      }
      const detail = result.stderr.trim();
      return { ok: false, problem: /permission denied/i.test(detail) ? "permission_denied" : "daemon_unreachable", detail };
    } catch (error) {
      if (error instanceof CommandNotFoundError) {
        return { ok: false, problem: "not_installed", detail: error.message };
      }
      throw error;
    }
  }

  async imageExists(image: string): Promise<boolean> {
    const result = await this.run("docker", ["image", "inspect", "--format", "{{.Id}}", image]);
    return result.exitCode === 0;
  }

  async start(spec: ContainerSpec): Promise<void> {
    const args = ["run", "--detach", "--init", "--name", spec.name];
    if (spec.user !== undefined) {
      args.push("--user", spec.user);
    }
    args.push(...securityOptArgs(spec.securityOpts));
    for (const [key, value] of Object.entries(spec.labels)) {
      args.push("--label", `${key}=${value}`);
    }
    for (const [key, value] of Object.entries(spec.env)) {
      args.push("--env", `${key}=${value}`);
    }
    for (const mount of spec.mounts) {
      args.push("--volume", `${mount.hostPath}:${mount.containerPath}${mount.readOnly ? ":ro" : ""}`);
    }
    if (spec.network !== undefined) {
      args.push("--network", spec.network);
    }
    args.push(...limitArgs(spec.limits));
    args.push("--health-cmd", spec.healthCommand, "--health-interval", "2s", "--health-retries", "3", spec.image);
    const result = await this.run("docker", args);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `docker run ended with code ${String(result.exitCode)}`);
    }
  }

  async inspect(name: string): Promise<ContainerInfo | undefined> {
    const result = await this.run("docker", ["inspect", "--format", "{{json .}}", name]);
    if (result.exitCode !== 0) {
      // Only "does not exist" means `undefined`; another error (Docker engine sluggish or briefly gone, e.g. Rancher
      // Desktop on Windows) must not make a running runner appear stopped.
      if (isNoSuchObject(result.stderr)) {
        return undefined;
      }
      throw new Error(result.stderr.trim() || `docker inspect ended with code ${String(result.exitCode)}`);
    }
    return parseInspect(result.stdout);
  }

  async listManaged(): Promise<readonly ContainerInfo[]> {
    const result = await this.run("docker", ["ps", "--all", "--filter", `label=${LABEL_MANAGED}=true`, "--format", "{{.Names}}"]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || "docker ps failed");
    }
    const infos: ContainerInfo[] = [];
    for (const name of result.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "")) {
      const info = await this.inspect(name);
      if (info !== undefined) {
        infos.push(info);
      }
    }
    return infos;
  }

  async updateLimits(name: string, limits: RunnerLimits): Promise<void> {
    // A lifted limit means "0" or "-1" (processes) in Docker.
    const args = [
      "--cpus",
      String(limits.cpus ?? 0),
      "--memory",
      limits.memoryMb === undefined ? "0" : `${String(limits.memoryMb)}m`,
      "--memory-swap",
      limits.memoryMb === undefined ? "-1" : `${String(limits.memoryMb)}m`,
      "--pids-limit",
      String(limits.pidsLimit ?? -1),
    ];
    const result = await this.run("docker", ["update", ...args, name]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `docker update ended with code ${String(result.exitCode)}`);
    }
  }

  async stopAndRemove(name: string): Promise<void> {
    await this.run("docker", ["stop", "--time", "5", name]);
    await this.run("docker", ["rm", "--force", name]);
  }

  async removeVolumes(names: readonly string[]): Promise<void> {
    if (names.length === 0) {
      return;
    }
    const result = await this.run("docker", ["volume", "rm", "--force", ...names]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `docker volume rm ended with code ${String(result.exitCode)}`);
    }
  }

  async logsTail(name: string, lines: number): Promise<string> {
    const result = await this.run("docker", ["logs", "--tail", String(lines), name]);
    return `${result.stdout}${result.stderr}`.trim();
  }

  async logsSince(name: string, since: Date): Promise<string> {
    const result = await this.run("docker", ["logs", "--since", since.toISOString(), name]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `docker logs ended with code ${String(result.exitCode)}`);
    }
    return result.stdout;
  }

  async daemonTime(): Promise<Date | undefined> {
    const result = await this.run("docker", ["info", "--format", "{{.SystemTime}}"], { timeoutMs: 15_000 });
    const time = new Date(result.stdout.trim());
    return result.exitCode === 0 && !Number.isNaN(time.getTime()) ? time : undefined;
  }

  async startEgress(spec: EgressSpec): Promise<void> {
    // Remove leftovers of an earlier attempt (e.g. after a crash of the host) first.
    await this.removeEgress(spec.runnerId);
    try {
      await this.runChecked(egressNetworkArgs(spec.runnerId));
      await this.runChecked(egressProxyArgs(spec));
      // Only the proxy is additionally attached to the default network and thus has a way out.
      await this.runChecked(["network", "connect", "bridge", egressProxyName(spec.runnerId)]);
    } catch (error) {
      await this.removeEgress(spec.runnerId);
      throw error;
    }
  }

  async removeEgress(runnerId: string): Promise<void> {
    await this.run("docker", ["rm", "--force", egressProxyName(runnerId)]);
    await this.run("docker", ["network", "rm", egressNetworkName(runnerId)]);
  }

  async listEgressRunnerIds(): Promise<readonly string[]> {
    const ids = new Set<string>();
    const containers = await this.run("docker", ["ps", "--all", "--filter", `label=${LABEL_EGRESS_PROXY}=true`, "--format", `{{.Label "${LABEL_RUNNER_ID}"}}`]);
    const networks = await this.run("docker", ["network", "ls", "--filter", `label=${LABEL_EGRESS_NETWORK}=true`, "--format", `{{.Label "${LABEL_RUNNER_ID}"}}`]);
    for (const result of [containers, networks]) {
      if (result.exitCode !== 0) {
        throw new Error(result.stderr.trim() || "docker ps/network ls failed");
      }
      for (const line of result.stdout.split("\n").map((entry) => entry.trim())) {
        if (line !== "") {
          ids.add(line);
        }
      }
    }
    return [...ids];
  }

  private async runChecked(args: readonly string[]): Promise<void> {
    const result = await this.run("docker", args);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `docker ${args.slice(0, 2).join(" ")} ended with code ${String(result.exitCode)}`);
    }
  }
}

/** Parses the output of `docker inspect --format '{{json .}}'`; `undefined` if it is not a runner container. */
export function parseInspect(stdout: string): ContainerInfo | undefined {
  const parsed = InspectOutput.safeParse(JSON.parse(stdout));
  if (!parsed.success) {
    return undefined;
  }
  const runnerId = parsed.data.Config.Labels?.[LABEL_RUNNER_ID];
  if (runnerId === undefined) {
    return undefined;
  }
  return {
    name: parsed.data.Name.replace(/^\//, ""),
    runnerId,
    status: parsed.data.State.Status,
    health: parsed.data.State.Health?.Status ?? "none",
    exitCode: parsed.data.State.ExitCode,
    layout: parsed.data.Config.Labels?.[LABEL_LAYOUT],
    egress: parsed.data.Config.Labels?.[LABEL_EGRESS],
    projectId: parsed.data.Config.Labels?.[LABEL_PROJECT_ID],
    repositories: parsed.data.Config.Labels?.[LABEL_REPOSITORIES],
  };
}

/** Message of `docker inspect` for a container that does not exist (Docker, Podman, nerdctl). */
export function isNoSuchObject(stderr: string): boolean {
  return /no such (object|container)|not found/i.test(stderr);
}
