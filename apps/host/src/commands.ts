import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, hostname, totalmem } from "node:os";
import { join } from "node:path";
import type { HostCapability } from "@orca/protocol";
import { z } from "zod";
import { AUTO_DETECTED_CLIS, collectCapabilities, detectCliVersion, parseCapabilityOption } from "./capabilities.js";
import { FileBridge } from "./file-bridge.js";
import { AgentRelay } from "./agent-relay.js";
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

/** Übersetzt ein Docker-Prüfergebnis in eine verständliche Fehlermeldung (FR-HOST-03a). */
export function dockerProblemMessage(check: Extract<DockerCheck, { ok: false }>): string {
  switch (check.problem) {
    case "not_installed":
      return "Docker wurde nicht gefunden. hello-orca startet Runner als Docker-Container, daher ist Docker auf jedem Host Voraussetzung. Bitte Docker installieren (https://docs.docker.com/get-docker/) und erneut versuchen.";
    case "permission_denied":
      return "Der Zugriff auf Docker wurde verweigert. Bitte den Benutzer zur Gruppe «docker» hinzufügen (sudo usermod -aG docker $USER, danach neu anmelden) oder Docker Desktop verwenden.";
    case "daemon_unreachable":
      return `Der Docker-Daemon antwortet nicht. Bitte Docker starten (Docker Desktop öffnen bzw. sudo systemctl start docker) und erneut versuchen.${check.detail === "" ? "" : `\nDetails: ${check.detail}`}`;
  }
}

/** `orca-host join <link>`: Voraussetzungen prüfen, beitreten, Konfiguration speichern (FR-SRV-07, FR-HOST-02/03). */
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
  io.out(`Docker ${docker.version} gefunden.`);

  const custom: HostCapability[] = [];
  for (const value of options.capabilities) {
    const capability = parseCapabilityOption(value);
    if (capability === undefined) {
      throw new CliError(`Ungültige Capability «${value}». Erlaubt ist name oder name=version, z. B. gpu oder comfyui=1.2 (Kleinbuchstaben, Ziffern, Punkt, Unterstrich, Bindestrich).`);
    }
    custom.push(capability);
  }
  for (const cli of AUTO_DETECTED_CLIS) {
    const version = await detectCliVersion(cli);
    io.out(version === undefined ? `${cli}: nicht gefunden (Capability wird nicht gemeldet).` : `${cli}: Version ${version} erkannt.`);
  }

  const image = options.image ?? DEFAULT_RUNNER_IMAGE;
  if (!(await context.docker.imageExists(image))) {
    io.out(`Hinweis: Das Runner-Image «${image}» ist lokal noch nicht vorhanden. Bitte bauen: ${imageBuildCommand(image)}`);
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
  };
  context.store.save(instance);
  io.out(`Host «${name}» ist ${link.serverUrl} beigetreten. Konfiguration: ${context.store.filePath} (nur für Sie lesbar).`);
  io.out("Zum Verbinden: orca-host run");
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
  connecting: "verbindet …",
  connected: "verbunden",
  disconnected: "getrennt, versucht erneut",
  stopped: "gestoppt",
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

/** `orca-host run`: verbindet sich und bedient Runner-Aufträge bis SIGINT/SIGTERM (FR-SRV-09). */
export async function runCommand(context: CommandContext, options: { readonly server: string | undefined }, signal: AbortSignal): Promise<void> {
  const instance = context.store.select(options.server);
  const docker = await context.docker.check();
  if (!docker.ok) {
    throw new CliError(dockerProblemMessage(docker));
  }
  const logger = timestampedLogger(context.io.out);
  const stateFile = join(context.store.dir, stateFileName(instance.serverUrl));
  // Werkzeugkanal der Jobs (FR-MCP-01): je Runner ein Ordner mit den Job-Sockets, in den Container gemountet.
  // Ablage (Scratchpad) des Projekts: die Werkzeuge der Jobs laufen per HTTP mit dem Host-Token gegen den Server.
  const files = new FileBridge({ serverUrl: instance.serverUrl, hostId: instance.hostId, hostToken: instance.hostToken });
  const agents = new AgentRelay({ runsDir: join(context.store.dir, "run"), logger, files });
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

  // Eigene Anmeldungen von hello-orca (Claude, Codex, GitHub): Status, Anmelden aus dem Web-UI und frisch in jeden Job.
  const runnerUser = typeof process.getuid === "function" && typeof process.getgid === "function" ? `${String(process.getuid())}:${String(process.getgid())}` : undefined;
  const loginStore = new LoginStore(join(context.store.dir, "agent-logins"));
  const loginFlows = new LoginFlowManager({ store: loginStore, processes: dockerLoginProcess({ image: instance.runnerImage, user: runnerUser }), logger });
  const jobExec = new DockerExec();
  // CLI-Logins (Claude, Codex) für den Agent: nur die erlaubten Dateien, kopiert in einen eigenen Ordner (siehe mounts.ts).
  const loginStaging = new LoginStaging(join(context.store.dir, "host-login"));
  // Git-, SSH- und GitHub-Zugangsdaten: nur im Git-Sidecar, nie im Container des Agents (siehe git-sidecar.ts).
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
    // Der in hello-orca angemeldete GitHub-Login hat Vorrang vor dem Login auf dem Rechner (gh-Konfiguration).
    ghHosts: () => (loginStore.source("github") === "orca" ? loginStore.secret("github") : undefined),
  });

  const clientRef: { current: HostClient | undefined } = { current: undefined };
  const manager = new RunnerManager({
    docker: context.docker,
    image: instance.runnerImage,
    mounts: (runnerId) => {
      for (const problem of loginStaging.refresh()) {
        logger.warn(`CLI-Login nicht übernommen (${problem}).`);
      }
      return [loginStaging.mount(), ...agents.mountsFor(runnerId)];
    },
    git: gitSidecar,
    identity: () => readHostIdentity(runProcess),
    passwd: () => passwd.mount(),
    user: runnerUser,
    securityOpts: instance.runnerSecurityOpts,
    logger,
    onRemoved: (runnerId) => {
      agents.removeRunner(runnerId);
    },
    onReport: (report) => {
      clientRef.current?.send({ type: "runnerStatus", ...report });
      writeState();
    },
  });
  const client = new HostClient({
    serverUrl: instance.serverUrl,
    hostId: instance.hostId,
    hostToken: instance.hostToken,
    version: readHostVersion(),
    manager,
    jobs: new DockerJobExecutor({
      exec: jobExec,
      git: gitSidecar,
      config: DEFAULT_JOB_EXECUTOR_CONFIG,
      logger,
      agents,
      logins: new RunnerLoginSync(loginStore, jobExec, logger, () => loginStaging.refresh()),
      egress: manager,
    }),
    changeSets: new ChangeSetExecutor({ git: gitSidecar, logger }),
    agents,
    logins: { store: loginStore, flows: loginFlows },
    collectCapabilities: () => collectCapabilities(instance.capabilities),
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
  logger.info(`Host «${instance.name}» verbindet sich mit ${instance.serverUrl} (Image ${instance.runnerImage}).`);
  const poller = setInterval(() => {
    manager.poll().catch((error: unknown) => {
      logger.error(`Runner-Abgleich fehlgeschlagen: ${errorText(error)}`);
    });
  }, 5000);
  try {
    await client.run(signal);
  } catch (error) {
    if (error instanceof FatalHostError) {
      throw new CliError(`Verbindung endgültig abgewiesen: ${error.message}`);
    }
    throw error;
  } finally {
    clearInterval(poller);
    await loginFlows.stopAll();
    latest = { state: "stopped", detail: "Beendet.", at: new Date() };
    writeState();
  }
  logger.info("Beendet. Laufende Runner-Container bleiben bestehen und werden beim nächsten Start übernommen.");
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

/** `orca-host status`: beigetretene Instanzen, Verbindungsstand eines laufenden `run` und Docker. */
export async function statusCommand(context: CommandContext): Promise<void> {
  const { io } = context;
  const docker = await context.docker.check();
  io.out(docker.ok ? `Docker: bereit (Version ${docker.version})` : `Docker: nicht verfügbar. ${dockerProblemMessage(docker)}`);
  const instances = context.store.instances();
  if (instances.length === 0) {
    io.out("Noch keiner Instanz beigetreten. Zuerst: orca-host join <link>");
    return;
  }
  for (const instance of instances) {
    io.out(`\nInstanz ${instance.serverUrl}`);
    io.out(`  Host: ${instance.name} (${instance.hostId})`);
    io.out(`  Runner-Image: ${instance.runnerImage}`);
    if (instance.runnerSecurityOpts.length > 0) {
      io.out(`  Runner --security-opt: ${instance.runnerSecurityOpts.join(", ")}`);
    }
    io.out(`  Eigene Capabilities: ${instance.capabilities.length === 0 ? "keine" : instance.capabilities.map((c) => (c.version === undefined ? c.name : `${c.name}=${c.version}`)).join(", ")}`);
    const state = readRuntimeState(join(context.store.dir, stateFileName(instance.serverUrl)));
    if (state === undefined || !processAlive(state.pid)) {
      io.out("  Daemon: läuft nicht (orca-host run)");
      continue;
    }
    io.out(`  Daemon: PID ${String(state.pid)}, ${CONNECTION_LABELS[state.connection]} seit ${state.since}${state.detail === null ? "" : ` (${state.detail})`}`);
    io.out(`  Runner: ${state.runners.length === 0 ? "keine" : state.runners.map((r) => `${r.runnerId} (${r.state})`).join(", ")}`);
  }
}

export function defaultContext(): CommandContext {
  return { store: new ConfigStore(), docker: new CliDocker(), io: { out: (line) => { console.log(line); } } };
}
