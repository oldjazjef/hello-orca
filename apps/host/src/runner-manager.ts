import { isValidGitUrl, type RunnerLimitsMessage, type RunnerReport, type StartRunnerMessage } from "@orca/protocol";
import {
  type BindMount,
  type ContainerInfo,
  type ContainerSpec,
  type DockerAdapter,
  egressNetworkName,
  egressProxyName,
  egressProxyUrl,
  LABEL_EGRESS,
  LABEL_LAYOUT,
  LABEL_MANAGED,
  LABEL_PROJECT_ID,
  LABEL_RUNNER_ID,
  proxyEnv,
  RUNNER_LAYOUT,
  runnerVolumes,
} from "./docker.js";
import { type DeniedHost, type EgressView, parseDeniedHosts } from "./egress.js";
import { errorText } from "./errors.js";
import { FALLBACK_IDENTITY, type GitIdentity, identityEnv } from "./git-identity.js";
import type { GitSidecar } from "./git-sidecar.js";
import { mirrorSyncArgv } from "./job-plan.js";

export const CONTAINER_PREFIX = "orca-runner-";
/** File that the runner image's entrypoint creates as soon as all repositories are cloned. */
export const READY_FILE = "/tmp/orca-ready";

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface RunnerManagerOptions {
  readonly docker: DockerAdapter;
  readonly image: string;
  /** Additional bind mounts per runner (CLI logins, job sockets); evaluated when the container starts. Never git, SSH or GitHub credentials. */
  readonly mounts: (runnerId: string) => readonly BindMount[];
  /** Git sidecar: creates the repositories' mirror before the container starts (with the host's credentials). */
  readonly git: GitSidecar;
  /** Commit identity (`user.name`/`user.email` of the host); without it the neutral identity. */
  readonly identity?: () => Promise<GitIdentity>;
  /** Mount for `/etc/passwd` if the host user's uid is unknown to the image (see `passwd.ts`). */
  readonly passwd?: () => Promise<BindMount | undefined>;
  /** `uid:gid` of the host user (not on Windows). */
  readonly user: string | undefined;
  /** `--security-opt` per runner from the configuration (`runnerSecurityOpts`). */
  readonly securityOpts?: readonly string[];
  readonly logger: Logger;
  /** Called on every state change of a runner (e.g. to send `runnerStatus`). */
  readonly onReport: (report: RunnerReport) => void;
  /** Called after a runner's container was removed via `stopRunner` (cleaning up host folders). */
  readonly onRemoved?: (runnerId: string) => void;
  /** Initial value for the limit until the server announces the real limit via `welcome`. */
  readonly maxRunners?: number;
}

interface Tracked {
  state: RunnerReport["state"];
  error: string | undefined;
}

export function containerName(runnerId: string): string {
  return `${CONTAINER_PREFIX}${runnerId}`;
}

/** Command for building the runner image. The build context is the repo root because the image contains the runner MCP server. */
export function imageBuildCommand(image: string): string {
  return `docker build -f images/runner/Dockerfile -t ${image} .`;
}

/**
 * Starts and monitors this host's runner containers (FR-RUN-02/03). Holds the state per runner and reports
 * only changes. The limit of concurrent runners (FR-HOST-05) is enforced here locally, independent of the server.
 */
export class RunnerManager implements EgressView {
  private readonly runners = new Map<string, Tracked>();
  /** Runners whose `docker run` is still running: reconciliation does not touch them, otherwise they would count as stopped before the container exists. */
  private readonly launching = new Set<string>();
  /** Runners with a network allowlist: address of the egress proxy. Runners with an open network are not in it. */
  private readonly proxies = new Map<string, string>();
  /** Is a reconciliation running? A slow Docker (e.g. Rancher Desktop) must not let reconciliations overlap. */
  private polling = false;
  private maxRunners: number;
  private paused = false;

  constructor(private readonly options: RunnerManagerOptions) {
    this.maxRunners = options.maxRunners ?? 1;
  }

  applySettings(settings: { readonly maxRunners: number; readonly paused: boolean }): void {
    this.maxRunners = settings.maxRunners;
    this.paused = settings.paused;
  }

  /** Current state of all known runners (for `hello` and heartbeats). */
  reports(): RunnerReport[] {
    return [...this.runners].map(([runnerId, tracked]) => toReport(runnerId, tracked));
  }

  /** Removes finished runners from memory as soon as the server knows them via heartbeat acknowledgement. */
  pruneTerminal(): void {
    for (const [runnerId, tracked] of [...this.runners]) {
      if (!isActive(tracked.state)) {
        this.runners.delete(runnerId);
      }
    }
  }

  activeCount(): number {
    return [...this.runners.values()].filter((tracked) => isActive(tracked.state)).length;
  }

  /**
   * Adopts containers that are already running (daemon restart) so that they keep being monitored. Containers from an
   * older version (without the label `orca.layout`) have the host's credentials in the agent's container and are not
   * adopted but removed together with their volumes; the server restarts the runner as needed. Running jobs on them are lost.
   */
  async adoptExisting(): Promise<void> {
    const adopted = new Set<string>();
    for (const container of await this.options.docker.listManaged()) {
      const current = container.layout === RUNNER_LAYOUT;
      const usable = container.status === "running" || container.status === "created" || container.status === "restarting";
      // With an allowlist the proxy must still be running; otherwise the runner would have no way out and is restarted.
      const proxyOk = container.egress !== "allowlist" || (await this.proxyRunning(container.runnerId));
      if (current && usable && proxyOk) {
        this.runners.set(container.runnerId, { state: stateOf(container), error: undefined });
        if (container.egress === "allowlist") {
          this.proxies.set(container.runnerId, egressProxyUrl(container.runnerId));
        }
        adopted.add(container.runnerId);
      } else {
        if (!current) {
          this.options.logger.warn(`Runner ${container.runnerId}: container from an older version (with credentials in the container or open network) is being removed.`);
        }
        await this.options.docker.stopAndRemove(container.name);
        await this.removeEgress(container.runnerId);
        await this.removeVolumes(container.runnerId);
      }
    }
    // Clean up proxy containers and networks without an adopted runner (e.g. after a crash in the middle of starting).
    try {
      for (const runnerId of await this.options.docker.listEgressRunnerIds()) {
        if (!adopted.has(runnerId)) {
          await this.removeEgress(runnerId);
        }
      }
    } catch (error) {
      this.options.logger.warn(`Egress leftovers not cleaned up (${errorText(error)}).`);
    }
  }

  private async proxyRunning(runnerId: string): Promise<boolean> {
    try {
      return (await this.options.docker.inspect(egressProxyName(runnerId)))?.status === "running";
    } catch {
      return false;
    }
  }

  proxyUrlOf(runnerId: string): string | undefined {
    return this.proxies.get(runnerId);
  }

  async mark(runnerId: string): Promise<Date | undefined> {
    if (!this.proxies.has(runnerId)) {
      return undefined;
    }
    return (await this.options.docker.daemonTime().catch(() => undefined)) ?? new Date();
  }

  async deniedSince(runnerId: string, since: Date): Promise<readonly DeniedHost[]> {
    if (!this.proxies.has(runnerId)) {
      return [];
    }
    try {
      return parseDeniedHosts(await this.options.docker.logsSince(egressProxyName(runnerId), since));
    } catch (error) {
      this.options.logger.warn(`Runner ${runnerId}: blocked hosts not readable (${errorText(error)}).`);
      return [];
    }
  }

  async handleStart(message: StartRunnerMessage): Promise<void> {
    const existing = this.runners.get(message.runnerId);
    if (existing !== undefined && isActive(existing.state)) {
      this.options.onReport(toReport(message.runnerId, existing)); // delivered twice (e.g. after a reconnect): idempotent
      return;
    }
    if (this.paused) {
      this.fail(message.runnerId, "The host is paused.");
      return;
    }
    if (this.activeCount() >= this.maxRunners) {
      this.fail(message.runnerId, `The local limit of ${String(this.maxRunners)} concurrent runners has been reached.`);
      return;
    }
    // The same check as the server: only https, ssh or git@host:path, never anything git interprets as an option or transport.
    const unsafe = message.repositories.find((repository) => !isValidGitUrl(repository.url));
    if (unsafe !== undefined) {
      this.fail(message.runnerId, `Invalid repository URL for "${unsafe.alias}".`);
      return;
    }
    this.launching.add(message.runnerId);
    this.set(message.runnerId, { state: "starting", error: undefined });
    try {
      if (!(await this.options.docker.imageExists(this.options.image))) {
        throw new Error(`The Docker image "${this.options.image}" does not exist. Please build it: ${imageBuildCommand(this.options.image)}`);
      }
      // The mirror first: the sidecar clones with the host's credentials; the agent's container then clones from the mirror.
      await this.syncMirrors(message);
      // Network allowlist: first proxy and internal network, then the runner, which is attached only to this network.
      if (message.network.mode === "allowlist") {
        await this.options.docker.startEgress({ runnerId: message.runnerId, image: this.options.image, allow: message.network.allow });
        this.proxies.set(message.runnerId, egressProxyUrl(message.runnerId));
      }
      await this.options.docker.start(await this.specFor(message));
      this.options.logger.info(`Runner ${message.runnerId} started (${containerName(message.runnerId)}).`);
    } catch (error) {
      await this.removeEgress(message.runnerId);
      await this.removeVolumes(message.runnerId);
      this.fail(message.runnerId, errorText(error));
    } finally {
      this.launching.delete(message.runnerId);
    }
  }

  /** "Sandbox" plugin: new limits for a running runner (`docker update`). Errors are logged; the runner keeps running. */
  async handleLimits(message: RunnerLimitsMessage): Promise<void> {
    try {
      await this.options.docker.updateLimits(containerName(message.runnerId), message.limits);
      this.options.logger.info(`Runner ${message.runnerId}: limits updated.`);
    } catch (error) {
      this.options.logger.warn(`Runner ${message.runnerId}: limits not updated (${errorText(error)}).`);
    }
  }

  /** Stops and removes the container; reports `stopped` even if it did not (or no longer) exist. */
  async handleStop(runnerId: string): Promise<void> {
    try {
      await this.options.docker.stopAndRemove(containerName(runnerId));
    } catch (error) {
      this.options.logger.error(`Runner ${runnerId} could not be stopped: ${errorText(error)}`);
      this.fail(runnerId, errorText(error));
      return;
    }
    await this.removeEgress(runnerId);
    await this.removeVolumes(runnerId);
    this.set(runnerId, { state: "stopped", error: undefined });
    try {
      this.options.onRemoved?.(runnerId);
    } catch (error) {
      this.options.logger.warn(`Runner ${runnerId}: folder not cleaned up (${errorText(error)}).`);
    }
    this.options.logger.info(`Runner ${runnerId} stopped.`);
  }

  /** Reconciles the state with Docker: `starting` -> `running` (healthcheck), finished containers -> `stopped`/`failed`. */
  async poll(): Promise<void> {
    if (this.polling) {
      return;
    }
    this.polling = true;
    try {
      for (const [runnerId, tracked] of [...this.runners]) {
        await this.pollOne(runnerId, tracked);
      }
    } finally {
      this.polling = false;
    }
  }

  private async pollOne(runnerId: string, tracked: Tracked): Promise<void> {
    if (!isActive(tracked.state) || this.launching.has(runnerId)) {
      return;
    }
    let container: ContainerInfo | undefined;
    try {
      container = await this.options.docker.inspect(containerName(runnerId));
    } catch (error) {
      // Docker did not respond: keep the state and ask again on the next reconciliation.
      this.options.logger.warn(`Runner ${runnerId}: state not queryable (${errorText(error)}).`);
      return;
    }
    // While querying the runner may have changed (stop, new start): then the newer state applies.
    if (this.runners.get(runnerId) !== tracked || this.launching.has(runnerId)) {
      return;
    }
    if (container === undefined) {
      this.set(runnerId, { state: "stopped", error: undefined });
      await this.removeEgress(runnerId);
      await this.removeVolumes(runnerId);
    } else if (container.status === "running") {
      const next = stateOf(container);
      if (next !== tracked.state) {
        this.set(runnerId, { state: next, error: undefined });
      }
    } else {
      await this.finish(runnerId, container);
    }
  }

  private async finish(runnerId: string, container: ContainerInfo): Promise<void> {
    // The runner is no longer running: the proxy is no longer needed.
    await this.removeEgress(runnerId);
    if (container.exitCode === 0) {
      this.set(runnerId, { state: "stopped", error: undefined });
      return;
    }
    const logs = await this.options.docker.logsTail(container.name, 15).catch(() => "");
    this.fail(runnerId, `The container exited with code ${String(container.exitCode)}.${logs === "" ? "" : `\n${logs}`}`);
  }

  /** Creates the mirror of each repository in the git sidecar; an error (e.g. missing permission) aborts the start. */
  private async syncMirrors(message: StartRunnerMessage): Promise<void> {
    for (const repository of message.repositories) {
      const result = await this.options.git.start(message.runnerId, mirrorSyncArgv(repository.alias, repository.url, repository.defaultBranch)).finished;
      if (result.exitCode !== 0) {
        const output = (result.stderr.trim() || result.stdout.trim()).slice(-1000);
        throw new Error(`The repository "${repository.alias}" could not be loaded${output === "" ? ` (code ${String(result.exitCode)})` : `: ${output}`}`);
      }
    }
  }

  /** Removes the proxy container and internal network of a runner (after the runner container that is attached to the network); errors are only logged. */
  private async removeEgress(runnerId: string): Promise<void> {
    this.proxies.delete(runnerId);
    try {
      await this.options.docker.removeEgress(runnerId);
    } catch (error) {
      this.options.logger.warn(`Runner ${runnerId}: network proxy not removed (${errorText(error)}).`);
    }
  }

  /** Removes a runner's Docker volumes (mirror, clones, worktrees); errors are only logged. */
  private async removeVolumes(runnerId: string): Promise<void> {
    const volumes = runnerVolumes(runnerId);
    try {
      await this.options.docker.removeVolumes([volumes.mirror, volumes.project, volumes.work]);
    } catch (error) {
      this.options.logger.warn(`Runner ${runnerId}: volumes not removed (${errorText(error)}).`);
    }
  }

  private async specFor(message: StartRunnerMessage): Promise<ContainerSpec> {
    const identity = (await this.options.identity?.().catch(() => undefined)) ?? FALLBACK_IDENTITY;
    const passwd = await this.options.passwd?.();
    const volumes = runnerVolumes(message.runnerId);
    return {
      name: containerName(message.runnerId),
      image: this.options.image,
      labels: { [LABEL_MANAGED]: "true", [LABEL_RUNNER_ID]: message.runnerId, [LABEL_PROJECT_ID]: message.projectId, [LABEL_LAYOUT]: RUNNER_LAYOUT, [LABEL_EGRESS]: message.network.mode },
      env: {
        ORCA_RUNNER_ID: message.runnerId,
        ORCA_PROJECT_ID: message.projectId,
        // Without URLs: the agent clones from the mirror and does not need the remote's address.
        ORCA_REPOSITORIES: JSON.stringify(message.repositories.map((repository) => ({ alias: repository.alias, defaultBranch: repository.defaultBranch }))),
        HOME: "/home/runner",
        GIT_TERMINAL_PROMPT: "0",
        ...identityEnv(identity),
        // Only via the proxy is there a way out; anything that ignores it has no route.
        ...(message.network.mode === "allowlist" ? proxyEnv(egressProxyUrl(message.runnerId)) : {}),
      },
      mounts: [
        ...this.options.mounts(message.runnerId),
        ...(passwd === undefined ? [] : [passwd]),
        // The agent sees the mirror read-only; only the git sidecar can write it.
        { hostPath: volumes.mirror, containerPath: "/orca/mirror", readOnly: true },
        { hostPath: volumes.project, containerPath: "/project", readOnly: false },
        { hostPath: volumes.work, containerPath: "/work", readOnly: false },
      ],
      user: this.options.user,
      securityOpts: this.options.securityOpts ?? [],
      healthCommand: `test -f ${READY_FILE}`,
      limits: message.limits,
      network: message.network.mode === "allowlist" ? egressNetworkName(message.runnerId) : undefined,
    };
  }

  private fail(runnerId: string, error: string): void {
    this.options.logger.warn(`Runner ${runnerId}: ${error}`);
    this.set(runnerId, { state: "failed", error: error.slice(0, 2000) });
  }

  private set(runnerId: string, next: Tracked): void {
    this.runners.set(runnerId, next);
    this.options.onReport(toReport(runnerId, next));
  }
}

function isActive(state: RunnerReport["state"]): boolean {
  return state === "starting" || state === "running";
}

function stateOf(container: ContainerInfo): RunnerReport["state"] {
  return container.status === "running" && container.health === "healthy" ? "running" : "starting";
}

function toReport(runnerId: string, tracked: Tracked): RunnerReport {
  return tracked.error === undefined ? { runnerId, state: tracked.state } : { runnerId, state: tracked.state, error: tracked.error };
}
