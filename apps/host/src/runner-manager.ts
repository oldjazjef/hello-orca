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
/** Datei, die der Entrypoint des Runner-Images anlegt, sobald alle Repositories geklont sind. */
export const READY_FILE = "/tmp/orca-ready";

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface RunnerManagerOptions {
  readonly docker: DockerAdapter;
  readonly image: string;
  /** Zusätzliche Bind-Mounts je Runner (CLI-Logins, Job-Sockets); wird beim Start des Containers ausgewertet. Nie Git-, SSH- oder GitHub-Zugangsdaten. */
  readonly mounts: (runnerId: string) => readonly BindMount[];
  /** Git-Sidecar: legt vor dem Start des Containers den Mirror der Repositories an (mit den Zugangsdaten des Hosts). */
  readonly git: GitSidecar;
  /** Commit-Identität (`user.name`/`user.email` des Hosts); ohne Angabe die neutrale Identität. */
  readonly identity?: () => Promise<GitIdentity>;
  /** Mount für `/etc/passwd`, wenn die uid des Host-Benutzers dem Image unbekannt ist (siehe `passwd.ts`). */
  readonly passwd?: () => Promise<BindMount | undefined>;
  /** `uid:gid` des Host-Benutzers (nicht unter Windows). */
  readonly user: string | undefined;
  /** `--security-opt` je Runner aus der Konfiguration (`runnerSecurityOpts`). */
  readonly securityOpts?: readonly string[];
  readonly logger: Logger;
  /** Wird bei jeder Zustandsänderung eines Runners aufgerufen (z. B. um `runnerStatus` zu senden). */
  readonly onReport: (report: RunnerReport) => void;
  /** Wird aufgerufen, nachdem der Container eines Runners per `stopRunner` entfernt wurde (Aufräumen von Host-Ordnern). */
  readonly onRemoved?: (runnerId: string) => void;
  /** Anfangswert für das Limit, bis der Server per `welcome` das echte Limit mitteilt. */
  readonly maxRunners?: number;
}

interface Tracked {
  state: RunnerReport["state"];
  error: string | undefined;
}

export function containerName(runnerId: string): string {
  return `${CONTAINER_PREFIX}${runnerId}`;
}

/** Befehl zum Bauen des Runner-Images. Der Build-Kontext ist das Repo-Root, weil das Image den Runner-MCP-Server enthält. */
export function imageBuildCommand(image: string): string {
  return `docker build -f images/runner/Dockerfile -t ${image} .`;
}

/**
 * Startet und überwacht die Runner-Container dieses Hosts (FR-RUN-02/03). Hält den Zustand pro Runner und meldet
 * nur Änderungen. Das Limit gleichzeitiger Runner (FR-HOST-05) wird hier lokal durchgesetzt, unabhängig vom Server.
 */
export class RunnerManager implements EgressView {
  private readonly runners = new Map<string, Tracked>();
  /** Runner, deren `docker run` noch läuft: Der Abgleich fasst sie nicht an, sonst gelten sie als gestoppt, bevor der Container existiert. */
  private readonly launching = new Set<string>();
  /** Runner mit Netzwerk-Allowlist: Adresse des Egress-Proxys. Runner mit offenem Netzwerk stehen nicht darin. */
  private readonly proxies = new Map<string, string>();
  /** Läuft gerade ein Abgleich? Ein langsames Docker (z. B. Rancher Desktop) darf Abgleiche nicht überlappen lassen. */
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

  /** Aktueller Zustand aller bekannten Runner (für `hello` und Heartbeats). */
  reports(): RunnerReport[] {
    return [...this.runners].map(([runnerId, tracked]) => toReport(runnerId, tracked));
  }

  /** Entfernt beendete Runner aus dem Gedächtnis, sobald der Server sie per Heartbeat-Bestätigung kennt. */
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
   * Übernimmt Container, die schon laufen (Neustart des Daemons), damit sie weiter überwacht werden. Container aus einer
   * älteren Version (ohne Label `orca.layout`) haben die Zugangsdaten des Hosts im Container des Agents und werden nicht
   * übernommen, sondern samt Volumes entfernt; der Server startet den Runner bei Bedarf neu. Laufende Jobs darauf gehen verloren.
   */
  async adoptExisting(): Promise<void> {
    const adopted = new Set<string>();
    for (const container of await this.options.docker.listManaged()) {
      const current = container.layout === RUNNER_LAYOUT;
      const usable = container.status === "running" || container.status === "created" || container.status === "restarting";
      // Mit Allowlist muss der Proxy noch laufen; sonst hätte der Runner keinen Weg nach draussen und wird neu gestartet.
      const proxyOk = container.egress !== "allowlist" || (await this.proxyRunning(container.runnerId));
      if (current && usable && proxyOk) {
        this.runners.set(container.runnerId, { state: stateOf(container), error: undefined });
        if (container.egress === "allowlist") {
          this.proxies.set(container.runnerId, egressProxyUrl(container.runnerId));
        }
        adopted.add(container.runnerId);
      } else {
        if (!current) {
          this.options.logger.warn(`Runner ${container.runnerId}: Container aus einer älteren Version (mit Zugangsdaten im Container oder offenem Netzwerk) wird entfernt.`);
        }
        await this.options.docker.stopAndRemove(container.name);
        await this.removeEgress(container.runnerId);
        await this.removeVolumes(container.runnerId);
      }
    }
    // Proxy-Container und Netzwerke ohne übernommenen Runner (z. B. nach einem Absturz mitten im Start) aufräumen.
    try {
      for (const runnerId of await this.options.docker.listEgressRunnerIds()) {
        if (!adopted.has(runnerId)) {
          await this.removeEgress(runnerId);
        }
      }
    } catch (error) {
      this.options.logger.warn(`Egress-Reste nicht aufgeräumt (${errorText(error)}).`);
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
      this.options.logger.warn(`Runner ${runnerId}: Blockierte Hosts nicht lesbar (${errorText(error)}).`);
      return [];
    }
  }

  async handleStart(message: StartRunnerMessage): Promise<void> {
    const existing = this.runners.get(message.runnerId);
    if (existing !== undefined && isActive(existing.state)) {
      this.options.onReport(toReport(message.runnerId, existing)); // doppelt zugestellt (z. B. nach Reconnect): idempotent
      return;
    }
    if (this.paused) {
      this.fail(message.runnerId, "Der Host ist pausiert.");
      return;
    }
    if (this.activeCount() >= this.maxRunners) {
      this.fail(message.runnerId, `Das lokale Limit von ${String(this.maxRunners)} gleichzeitigen Runnern ist erreicht.`);
      return;
    }
    // Dieselbe Prüfung wie der Server: nur https, ssh oder git@host:pfad, nie etwas, das git als Option oder Transport deutet.
    const unsafe = message.repositories.find((repository) => !isValidGitUrl(repository.url));
    if (unsafe !== undefined) {
      this.fail(message.runnerId, `Ungültige Repository-URL für «${unsafe.alias}».`);
      return;
    }
    this.launching.add(message.runnerId);
    this.set(message.runnerId, { state: "starting", error: undefined });
    try {
      if (!(await this.options.docker.imageExists(this.options.image))) {
        throw new Error(`Das Docker-Image «${this.options.image}» existiert nicht. Bitte bauen: ${imageBuildCommand(this.options.image)}`);
      }
      // Zuerst der Mirror: Der Sidecar klont mit den Zugangsdaten des Hosts; der Container des Agents klont danach vom Mirror.
      await this.syncMirrors(message);
      // Netzwerk-Allowlist: erst Proxy und internes Netzwerk, dann der Runner, der nur in diesem Netzwerk hängt.
      if (message.network.mode === "allowlist") {
        await this.options.docker.startEgress({ runnerId: message.runnerId, image: this.options.image, allow: message.network.allow });
        this.proxies.set(message.runnerId, egressProxyUrl(message.runnerId));
      }
      await this.options.docker.start(await this.specFor(message));
      this.options.logger.info(`Runner ${message.runnerId} gestartet (${containerName(message.runnerId)}).`);
    } catch (error) {
      await this.removeEgress(message.runnerId);
      await this.removeVolumes(message.runnerId);
      this.fail(message.runnerId, errorText(error));
    } finally {
      this.launching.delete(message.runnerId);
    }
  }

  /** Plugin «Sandbox»: Neue Grenzen für einen laufenden Runner (`docker update`). Fehler werden protokolliert; der Runner läuft weiter. */
  async handleLimits(message: RunnerLimitsMessage): Promise<void> {
    try {
      await this.options.docker.updateLimits(containerName(message.runnerId), message.limits);
      this.options.logger.info(`Runner ${message.runnerId}: Grenzen aktualisiert.`);
    } catch (error) {
      this.options.logger.warn(`Runner ${message.runnerId}: Grenzen nicht aktualisiert (${errorText(error)}).`);
    }
  }

  /** Stoppt und entfernt den Container; meldet `stopped`, auch wenn er nicht (mehr) existierte. */
  async handleStop(runnerId: string): Promise<void> {
    try {
      await this.options.docker.stopAndRemove(containerName(runnerId));
    } catch (error) {
      this.options.logger.error(`Runner ${runnerId} konnte nicht gestoppt werden: ${errorText(error)}`);
      this.fail(runnerId, errorText(error));
      return;
    }
    await this.removeEgress(runnerId);
    await this.removeVolumes(runnerId);
    this.set(runnerId, { state: "stopped", error: undefined });
    try {
      this.options.onRemoved?.(runnerId);
    } catch (error) {
      this.options.logger.warn(`Runner ${runnerId}: Ordner nicht aufgeräumt (${errorText(error)}).`);
    }
    this.options.logger.info(`Runner ${runnerId} gestoppt.`);
  }

  /** Gleicht den Zustand mit Docker ab: `starting` -> `running` (Healthcheck), beendete Container -> `stopped`/`failed`. */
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
      // Docker hat nicht geantwortet: Zustand behalten und beim nächsten Abgleich erneut fragen.
      this.options.logger.warn(`Runner ${runnerId}: Zustand nicht abfragbar (${errorText(error)}).`);
      return;
    }
    // Während des Abfragens kann sich der Runner geändert haben (Stopp, neuer Start): dann gilt der neuere Zustand.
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
    // Der Runner läuft nicht mehr: Der Proxy wird nicht mehr gebraucht.
    await this.removeEgress(runnerId);
    if (container.exitCode === 0) {
      this.set(runnerId, { state: "stopped", error: undefined });
      return;
    }
    const logs = await this.options.docker.logsTail(container.name, 15).catch(() => "");
    this.fail(runnerId, `Der Container ist mit Code ${String(container.exitCode)} beendet.${logs === "" ? "" : `\n${logs}`}`);
  }

  /** Legt den Mirror jedes Repositories im Git-Sidecar an; ein Fehler (z. B. fehlende Berechtigung) bricht den Start ab. */
  private async syncMirrors(message: StartRunnerMessage): Promise<void> {
    for (const repository of message.repositories) {
      const result = await this.options.git.start(message.runnerId, mirrorSyncArgv(repository.alias, repository.url, repository.defaultBranch)).finished;
      if (result.exitCode !== 0) {
        const output = (result.stderr.trim() || result.stdout.trim()).slice(-1000);
        throw new Error(`Das Repository «${repository.alias}» konnte nicht geladen werden${output === "" ? ` (Code ${String(result.exitCode)})` : `: ${output}`}`);
      }
    }
  }

  /** Entfernt Proxy-Container und internes Netzwerk eines Runners (nach dem Runner-Container, der am Netzwerk hängt); Fehler werden nur protokolliert. */
  private async removeEgress(runnerId: string): Promise<void> {
    this.proxies.delete(runnerId);
    try {
      await this.options.docker.removeEgress(runnerId);
    } catch (error) {
      this.options.logger.warn(`Runner ${runnerId}: Netzwerk-Proxy nicht entfernt (${errorText(error)}).`);
    }
  }

  /** Entfernt die Docker-Volumes eines Runners (Mirror, Klone, Worktrees); Fehler werden nur protokolliert. */
  private async removeVolumes(runnerId: string): Promise<void> {
    const volumes = runnerVolumes(runnerId);
    try {
      await this.options.docker.removeVolumes([volumes.mirror, volumes.project, volumes.work]);
    } catch (error) {
      this.options.logger.warn(`Runner ${runnerId}: Volumes nicht entfernt (${errorText(error)}).`);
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
        // Ohne URLs: Der Agent klont vom Mirror und braucht die Adresse des Remotes nicht.
        ORCA_REPOSITORIES: JSON.stringify(message.repositories.map((repository) => ({ alias: repository.alias, defaultBranch: repository.defaultBranch }))),
        HOME: "/home/runner",
        GIT_TERMINAL_PROMPT: "0",
        ...identityEnv(identity),
        // Nur über den Proxy gibt es einen Weg nach draussen; was ihn ignoriert, hat keine Route.
        ...(message.network.mode === "allowlist" ? proxyEnv(egressProxyUrl(message.runnerId)) : {}),
      },
      mounts: [
        ...this.options.mounts(message.runnerId),
        ...(passwd === undefined ? [] : [passwd]),
        // Der Agent sieht den Mirror nur lesend; schreiben kann ihn nur der Git-Sidecar.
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
