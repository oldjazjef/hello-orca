import type { RunnerLimits } from "@orca/protocol";
import { z } from "zod";
import { CommandNotFoundError, type CommandRunner, runCommand } from "./exec.js";

/** Label, an dem `orca-host` seine Runner-Container erkennt. */
export const LABEL_MANAGED = "orca.managed";
export const LABEL_RUNNER_ID = "orca.runner-id";
export const LABEL_PROJECT_ID = "orca.project-id";
/**
 * Label mit der Version des Aufbaus eines Runners. Ab `RUNNER_LAYOUT` hat der Container des Agents keine Git-, SSH- oder
 * GitHub-Zugangsdaten (die liegen nur im Git-Sidecar). Ältere Container tragen das Label nicht und werden beim Start nicht
 * übernommen, sondern entfernt.
 */
export const LABEL_LAYOUT = "orca.layout";
export const RUNNER_LAYOUT = "3";
/**
 * Label am Runner-Container: Netzwerkmodus (`allowlist` = nur über den Egress-Proxy, `open`). Layout 3 trennt Runner mit
 * erzwungener Netzwerk-Allowlist (internes Docker-Netzwerk plus Proxy) von Runnern aus Layout 2 mit offenem Netzwerk,
 * die nicht übernommen werden.
 */
export const LABEL_EGRESS = "orca.egress";
/** Label an Egress-Proxy-Container und -Netzwerken; die Runner-ID steht in `orca.runner-id`. Diese Container tragen nie `orca.managed`. */
export const LABEL_EGRESS_PROXY = "orca.egress-proxy";
export const LABEL_EGRESS_NETWORK = "orca.egress-network";

/** Port, auf dem der Egress-Proxy im internen Netzwerk lauscht. */
export const EGRESS_PROXY_PORT = 3128;
/** Start des Proxys im Runner-Image (apps/egress-proxy, siehe images/runner/Dockerfile). */
export const EGRESS_PROXY_ENTRYPOINT = "node";
export const EGRESS_PROXY_SCRIPT = "/opt/orca/egress-proxy/dist/index.js";

export function egressNetworkName(runnerId: string): string {
  return `orca-net-${runnerId}`;
}

export function egressProxyName(runnerId: string): string {
  return `orca-proxy-${runnerId}`;
}

/** Adresse des Proxys für den Runner: der Containername, den Docker im benutzerdefinierten Netzwerk auflöst. */
export function egressProxyUrl(runnerId: string): string {
  return `http://${egressProxyName(runnerId)}:${String(EGRESS_PROXY_PORT)}`;
}

/** Umgebung des Runners für den Proxy: alle gängigen Schreibweisen, `localhost` bleibt direkt. */
export function proxyEnv(proxyUrl: string): Record<string, string> {
  return {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    NO_PROXY: "localhost,127.0.0.1",
    no_proxy: "localhost,127.0.0.1",
  };
}

/** Egress-Proxy eines Runners: eigener Container im internen Netzwerk des Runners und im Standardnetzwerk (nur er hat einen Weg nach draussen). */
export interface EgressSpec {
  readonly runnerId: string;
  readonly image: string;
  /** Erlaubte Hosts (Namen und `*.suffix`). */
  readonly allow: readonly string[];
}

/** Argumente für `docker network create` des internen Netzwerks eines Runners (ohne Weg nach draussen). */
export function egressNetworkArgs(runnerId: string): string[] {
  return ["network", "create", "--internal", "--label", `${LABEL_EGRESS_NETWORK}=true`, "--label", `${LABEL_RUNNER_ID}=${runnerId}`, egressNetworkName(runnerId)];
}

/** Argumente für `docker run` des Egress-Proxys: gehärtet und klein; die Verbindung zum Standardnetzwerk folgt per `docker network connect`. */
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

/** Docker-Volumes eines Runners: Mirror der Repositories, Klone des Agents (`/project`) und Worktrees (`/work`). */
export interface RunnerVolumes {
  readonly mirror: string;
  readonly project: string;
  readonly work: string;
}

export function runnerVolumes(runnerId: string): RunnerVolumes {
  return { mirror: `orca-mirror-${runnerId}`, project: `orca-project-${runnerId}`, work: `orca-work-${runnerId}` };
}

/** Immer gesetzt: Ein Prozess im Container kann über setuid-Programme keine Rechte dazugewinnen (zusätzlich zu `securityOpts`). */
export const NO_NEW_PRIVILEGES = "no-new-privileges";

/** Alle `--security-opt` eines Containers: `no-new-privileges` plus die konfigurierten Werte (ohne Doppelung). */
export function securityOptArgs(securityOpts: readonly string[]): string[] {
  const all = securityOpts.includes(NO_NEW_PRIVILEGES) ? securityOpts : [NO_NEW_PRIVILEGES, ...securityOpts];
  return all.flatMap((option) => ["--security-opt", option]);
}

/** Bind-Mount eines Host-Pfads oder Mount eines benannten Docker-Volumes (dann steht der Volume-Name in `hostPath`). */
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
  /** `uid:gid`, damit gemountete Logins auch mit restriktiven Rechten lesbar sind; `undefined` unter Windows. */
  readonly user: string | undefined;
  /** Werte für `--security-opt` (z. B. `seccomp=unconfined`); leer heisst Docker-Standard. */
  readonly securityOpts: readonly string[];
  /** Shell-Befehl, der erfolgreich endet, sobald der Runner bereit ist (Repositories geklont). */
  readonly healthCommand: string;
  /** Grenzen des Containers (Plugin «Sandbox»); leer = unbegrenzt. */
  readonly limits?: RunnerLimits | undefined;
  /** Docker-Netzwerk, an das der Container angeschlossen wird (`--network`); ohne Angabe das Standardnetzwerk. */
  readonly network?: string | undefined;
}

/** Docker-Optionen für die Grenzen eines Containers (`docker run` und `docker update`). Arbeitsspeicher und Swap gleich, damit die Grenze hart ist. */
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
  /** Docker-Zustand: `running`, `exited`, `created`, … */
  readonly status: string;
  /** Ergebnis des Healthchecks (`healthy`, `starting`, `unhealthy`) oder `none`. */
  readonly health: string;
  readonly exitCode: number;
  /** Wert des Labels `orca.layout`; `undefined` bei Containern aus älteren Versionen (mit Zugangsdaten im Container). */
  readonly layout: string | undefined;
  /** Wert des Labels `orca.egress` (`allowlist` oder `open`); `undefined` bei Containern aus älteren Versionen. */
  readonly egress: string | undefined;
}

/** Schmale Schnittstelle zu Docker; die Produktivimplementierung ruft das `docker`-CLI auf, Tests nutzen ein Fake. */
export interface DockerAdapter {
  check(): Promise<DockerCheck>;
  imageExists(image: string): Promise<boolean>;
  start(spec: ContainerSpec): Promise<void>;
  /** Ändert die Grenzen eines laufenden Containers; fehlende Grenzen werden aufgehoben. */
  updateLimits(name: string, limits: RunnerLimits): Promise<void>;
  /** `undefined`, wenn es den Container nicht gibt; andere Fehler von Docker werden geworfen. */
  inspect(name: string): Promise<ContainerInfo | undefined>;
  /** Alle von `orca-host` angelegten Container (auch beendete). */
  listManaged(): Promise<readonly ContainerInfo[]>;
  /** Stoppt und entfernt den Container; ein nicht vorhandener Container ist kein Fehler. */
  stopAndRemove(name: string): Promise<void>;
  /** Entfernt Docker-Volumes; nicht vorhandene sind kein Fehler. */
  removeVolumes(names: readonly string[]): Promise<void>;
  logsTail(name: string, lines: number): Promise<string>;
  /** Ausgabe eines Containers seit `since` (Standardausgabe und Fehlerausgabe). */
  logsSince(name: string, since: Date): Promise<string>;
  /** Uhrzeit des Docker-Daemons (kann von der des Hosts abweichen, z. B. in der VM von Docker Desktop); `undefined`, wenn nicht abfragbar. */
  daemonTime(): Promise<Date | undefined>;
  /** Legt Netzwerk und Proxy-Container eines Runners an (siehe `EgressSpec`); räumt bei einem Fehler selbst auf. */
  startEgress(spec: EgressSpec): Promise<void>;
  /** Entfernt Proxy-Container und Netzwerk eines Runners; Nicht-Vorhandenes ist kein Fehler. */
  removeEgress(runnerId: string): Promise<void>;
  /** Runner-IDs, zu denen es noch einen Proxy-Container oder ein Egress-Netzwerk gibt. */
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
 * `DockerAdapter` über das `docker`-CLI (`child_process.execFile`, ohne Shell).
 *
 * Bewusst kein `dockerode`: Das CLI ist auf jedem Host ohnehin vorhanden (Voraussetzung FR-HOST-03a), respektiert
 * `DOCKER_HOST`, Docker-Kontexte und Rootless-Setups wie der Benutzer sie eingerichtet hat, und braucht weder
 * zusätzliche Abhängigkeiten noch Typ-Definitionen. Die Ausgaben werden mit Zod geparst, es gibt keine Type-Assertions.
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
      throw new Error(result.stderr.trim() || `docker run endete mit Code ${String(result.exitCode)}`);
    }
  }

  async inspect(name: string): Promise<ContainerInfo | undefined> {
    const result = await this.run("docker", ["inspect", "--format", "{{json .}}", name]);
    if (result.exitCode !== 0) {
      // Nur «gibt es nicht» heisst `undefined`; ein anderer Fehler (Docker-Engine träge oder kurz weg, z. B. Rancher
      // Desktop unter Windows) darf einen laufenden Runner nicht als gestoppt erscheinen lassen.
      if (isNoSuchObject(result.stderr)) {
        return undefined;
      }
      throw new Error(result.stderr.trim() || `docker inspect endete mit Code ${String(result.exitCode)}`);
    }
    return parseInspect(result.stdout);
  }

  async listManaged(): Promise<readonly ContainerInfo[]> {
    const result = await this.run("docker", ["ps", "--all", "--filter", `label=${LABEL_MANAGED}=true`, "--format", "{{.Names}}"]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || "docker ps fehlgeschlagen");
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
    // Eine aufgehobene Grenze heisst bei Docker «0» bzw. «-1» (Prozesse).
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
      throw new Error(result.stderr.trim() || `docker update endete mit Code ${String(result.exitCode)}`);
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
      throw new Error(result.stderr.trim() || `docker volume rm endete mit Code ${String(result.exitCode)}`);
    }
  }

  async logsTail(name: string, lines: number): Promise<string> {
    const result = await this.run("docker", ["logs", "--tail", String(lines), name]);
    return `${result.stdout}${result.stderr}`.trim();
  }

  async logsSince(name: string, since: Date): Promise<string> {
    const result = await this.run("docker", ["logs", "--since", since.toISOString(), name]);
    if (result.exitCode !== 0) {
      throw new Error(result.stderr.trim() || `docker logs endete mit Code ${String(result.exitCode)}`);
    }
    return result.stdout;
  }

  async daemonTime(): Promise<Date | undefined> {
    const result = await this.run("docker", ["info", "--format", "{{.SystemTime}}"], { timeoutMs: 15_000 });
    const time = new Date(result.stdout.trim());
    return result.exitCode === 0 && !Number.isNaN(time.getTime()) ? time : undefined;
  }

  async startEgress(spec: EgressSpec): Promise<void> {
    // Reste eines früheren Versuchs (z. B. nach einem Absturz des Hosts) zuerst entfernen.
    await this.removeEgress(spec.runnerId);
    try {
      await this.runChecked(egressNetworkArgs(spec.runnerId));
      await this.runChecked(egressProxyArgs(spec));
      // Nur der Proxy hängt zusätzlich am Standardnetzwerk und hat damit einen Weg nach draussen.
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
        throw new Error(result.stderr.trim() || "docker ps/network ls fehlgeschlagen");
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
      throw new Error(result.stderr.trim() || `docker ${args.slice(0, 2).join(" ")} endete mit Code ${String(result.exitCode)}`);
    }
  }
}

/** Parst die Ausgabe von `docker inspect --format '{{json .}}'`; `undefined`, wenn es kein Runner-Container ist. */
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
  };
}

/** Meldung von `docker inspect` für einen Container, den es nicht gibt (Docker, Podman, nerdctl). */
export function isNoSuchObject(stderr: string): boolean {
  return /no such (object|container)|not found/i.test(stderr);
}
