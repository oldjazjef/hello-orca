import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseComposePs, summarizeStack, type StackSummary } from "./compose-status.js";
import {
  buildPublicUrl,
  defaultConfig,
  normalizeVersion,
  type LocalServerConfig,
} from "./config.js";
import { applyConfig, buildEnv, getEnvValue, readConfig, setEnvValue } from "./env-file.js";
import type { CommandRunner, RunResult } from "./runner.js";

/** Dateien des Server-Bundles, die in den Ordner des lokalen Servers kopiert werden. */
export const BUNDLE_FILES = ["docker-compose.yml", ".env.example", "Caddyfile"] as const;
export const REGISTRY_HOST = "ghcr.io";

const DOCKER = "docker";
const SHORT_TIMEOUT_MS = 20_000;
const STATUS_TIMEOUT_MS = 30_000;
const LONG_TIMEOUT_MS = 30 * 60_000;

const DOCKER_INSTALL_URL = "https://docs.docker.com/get-docker/";
const LOGIN_HINT =
  "Die Images liegen in einer privaten Registry. Einmalig anmelden: «docker login ghcr.io -u <github-benutzer>» mit einem " +
  "Personal Access Token (classic) mit Berechtigung read:packages als Passwort (oder unten im Formular «Bei ghcr.io anmelden»).";

export type ActionResult =
  | { ok: true; message: string }
  | { ok: false; error: string; hint?: string };

export type DockerCheck = { ok: true; version: string } | { ok: false; error: string };

export interface ServerStatus extends StackSummary {
  installed: boolean;
  /** Fehlt `installed`, gibt es keine Adresse. */
  url: string | null;
}

export type StatusResult = { ok: true; status: ServerStatus } | { ok: false; error: string };
export type LogsResult = { ok: true; text: string } | { ok: false; error: string };

export interface ManagerDeps {
  runner: CommandRunner;
  /** Ordner mit den Bundle-Dateien (Ressourcen der App bzw. dist/server-bundle). */
  bundleDir: string;
  /** Arbeitsordner des Stacks (`<userData>/server`). */
  serverDir: string;
  /** `app.getVersion()` */
  appVersion: string;
  /** Fortschrittszeilen (Ausgabe von docker). */
  onOutput?: (line: string) => void;
  /** Liefert das Datenbank-Passwort (Hex); austauschbar für Tests. */
  randomPassword?: () => string;
}

/** Ist der Fehlertext von docker eine fehlende Anmeldung bei der Registry? */
export function isAuthError(text: string): boolean {
  return /unauthorized|denied|authentication required|requires authentication|no basic auth credentials|incorrect username or password|insufficient_scope/i.test(
    text,
  );
}

/** Meldet docker, dass der Daemon nicht läuft? */
export function isDaemonError(text: string): boolean {
  return /cannot connect to the docker daemon|error during connect|is the docker daemon running|docker daemon is not running|pipe\/docker_engine|docker\.sock/i.test(
    text,
  );
}

const DAEMON_MESSAGE = "Der Docker-Daemon antwortet nicht. Docker Desktop starten und warten, bis er läuft.";

function tail(text: string, maxChars = 800): string {
  const trimmed = text.trim();
  return trimmed.length > maxChars ? `…${trimmed.slice(trimmed.length - maxChars)}` : trimmed;
}

function describeFailure(step: string, result: RunResult): ActionResult {
  const text = `${result.stderr}\n${result.stdout}`;
  if (result.failure === "not-found") {
    return { ok: false, error: `Docker wurde nicht gefunden. Docker installieren: ${DOCKER_INSTALL_URL}` };
  }
  if (result.failure === "timeout") {
    return { ok: false, error: `${step} hat zu lange gedauert und wurde abgebrochen.` };
  }
  if (isDaemonError(text)) {
    return { ok: false, error: DAEMON_MESSAGE };
  }
  const detail = tail(result.stderr !== "" ? result.stderr : result.stdout);
  const error = `${step} ist fehlgeschlagen${result.exitCode === null ? "" : ` (Exit-Code ${String(result.exitCode)})`}${detail === "" ? "." : `: ${detail}`}`;
  return isAuthError(text) ? { ok: false, error, hint: LOGIN_HINT } : { ok: false, error };
}

export class LocalServerManager {
  private busy = false;

  constructor(private readonly deps: ManagerDeps) {}

  get serverDir(): string {
    return this.deps.serverDir;
  }

  defaults(): LocalServerConfig {
    return defaultConfig(this.deps.appVersion);
  }

  private get envPath(): string {
    return join(this.deps.serverDir, ".env");
  }

  isInstalled(): boolean {
    return existsSync(this.envPath) && existsSync(join(this.deps.serverDir, "docker-compose.yml"));
  }

  /** Die gespeicherten Einstellungen, oder `null`, wenn noch nichts eingerichtet ist. */
  readConfig(): LocalServerConfig | null {
    if (!this.isInstalled()) {
      return null;
    }
    return readConfig(readFileSync(this.envPath, "utf8"), this.defaults().version);
  }

  publicUrl(): string | null {
    const config = this.readConfig();
    return config === null ? null : buildPublicUrl(config);
  }

  private docker(args: readonly string[], timeoutMs: number, streaming = false): Promise<RunResult> {
    const onLine = streaming ? this.deps.onOutput : undefined;
    return this.deps.runner.run(DOCKER, args, {
      cwd: this.deps.serverDir,
      timeoutMs,
      ...(onLine === undefined ? {} : { onLine }),
    });
  }

  private compose(args: readonly string[], timeoutMs: number, streaming = false): Promise<RunResult> {
    return this.docker(["compose", "--env-file", ".env", ...args], timeoutMs, streaming);
  }

  private emit(line: string): void {
    this.deps.onOutput?.(line);
  }

  /** Nur ein verändernder Vorgang gleichzeitig. */
  private async exclusive(action: () => Promise<ActionResult>): Promise<ActionResult> {
    if (this.busy) {
      return { ok: false, error: "Es läuft bereits ein Vorgang. Bitte warten, bis er beendet ist." };
    }
    this.busy = true;
    try {
      return await action();
    } finally {
      this.busy = false;
    }
  }

  /** Prüft Docker, Compose v2 und den Daemon. */
  async checkDocker(): Promise<DockerCheck> {
    const version = await this.docker(["--version"], SHORT_TIMEOUT_MS);
    if (version.failure === "not-found") {
      return { ok: false, error: `Docker wurde nicht gefunden. Docker Desktop (Windows, macOS) bzw. Docker Engine (Linux) installieren: ${DOCKER_INSTALL_URL}` };
    }
    if (version.exitCode !== 0) {
      return { ok: false, error: "Docker ist installiert, antwortet aber nicht auf «docker --version»." };
    }
    const composeVersion = await this.docker(["compose", "version"], SHORT_TIMEOUT_MS);
    if (composeVersion.exitCode !== 0) {
      return { ok: false, error: "«docker compose» (Compose v2) fehlt. Docker Desktop aktualisieren bzw. das Compose-Plugin installieren." };
    }
    const info = await this.docker(["info"], SHORT_TIMEOUT_MS);
    if (info.exitCode !== 0) {
      return { ok: false, error: DAEMON_MESSAGE };
    }
    return { ok: true, version: version.stdout.trim() };
  }

  private async requireDocker(): Promise<ActionResult | null> {
    const check = await this.checkDocker();
    return check.ok ? null : { ok: false, error: check.error };
  }

  /** Kopiert die Bundle-Dateien in den Ordner des Servers (überschreibt vorhandene). */
  private copyBundle(): ActionResult | null {
    mkdirSync(this.deps.serverDir, { recursive: true });
    for (const name of BUNDLE_FILES) {
      const source = join(this.deps.bundleDir, name);
      if (!existsSync(source)) {
        return { ok: false, error: `Die Datei «${name}» fehlt in der App (${this.deps.bundleDir}). Bitte die App neu installieren.` };
      }
      copyFileSync(source, join(this.deps.serverDir, name));
    }
    return null;
  }

  private newPassword(): string {
    return this.deps.randomPassword?.() ?? randomBytes(24).toString("hex");
  }

  /**
   * Richtet den Server ein: kopiert die Dateien und erzeugt `.env` (mit zufälligem Passwort). Eine
   * vorhandene `.env` bleibt erhalten (Passwort!); nur die Einstellungen werden aktualisiert.
   */
  install(config: LocalServerConfig): Promise<ActionResult> {
    return this.exclusive(async () => {
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      const copyError = this.copyBundle();
      if (copyError !== null) {
        return copyError;
      }
      if (existsSync(this.envPath)) {
        writeFileSync(this.envPath, applyConfig(readFileSync(this.envPath, "utf8"), config), "utf8");
        return { ok: true, message: "Einstellungen aktualisiert. Die vorhandene Datenbank-Konfiguration bleibt unverändert." };
      }
      const template = readFileSync(join(this.deps.serverDir, ".env.example"), "utf8");
      writeFileSync(this.envPath, buildEnv(template, config, this.newPassword()), { encoding: "utf8", mode: 0o600 });
      return { ok: true, message: `Eingerichtet (Version ${config.version}, Adresse ${buildPublicUrl(config)}).` };
    });
  }

  /** Speichert geänderte Einstellungen; mit `apply` wird ein laufender Stack mit `up -d` neu angewendet. */
  saveConfig(config: LocalServerConfig, apply: boolean): Promise<ActionResult> {
    return this.exclusive(async () => {
      if (!this.isInstalled()) {
        return { ok: false, error: "Der lokale Server ist noch nicht eingerichtet." };
      }
      const previous = this.readConfig();
      writeFileSync(this.envPath, applyConfig(readFileSync(this.envPath, "utf8"), config), "utf8");
      const versionChanged = previous !== null && previous.version !== config.version;
      if (!apply) {
        return { ok: true, message: "Einstellungen gespeichert. Sie gelten ab dem nächsten Start." };
      }
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      const ps = await this.psSummary();
      if (ps === null || ps.phase === "stopped") {
        return { ok: true, message: "Einstellungen gespeichert. Sie gelten ab dem nächsten Start." };
      }
      const started = await this.bringUp(versionChanged);
      return started.ok ? { ok: true, message: "Einstellungen gespeichert und angewendet." } : started;
    });
  }

  /** Images aus dem Compose-Projekt, die lokal fehlen. */
  private async missingImages(): Promise<string[] | RunResult> {
    const list = await this.compose(["config", "--images"], STATUS_TIMEOUT_MS);
    if (list.exitCode !== 0) {
      return list;
    }
    const missing: string[] = [];
    for (const image of list.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "")) {
      const inspect = await this.docker(["image", "inspect", "--format", "{{.Id}}", image], SHORT_TIMEOUT_MS);
      if (inspect.exitCode !== 0) {
        missing.push(image);
      }
    }
    return missing;
  }

  /** `up -d`, vorher `pull`, wenn ein Image fehlt (oder `forcePull`). */
  private async bringUp(forcePull: boolean): Promise<ActionResult> {
    const missing = await this.missingImages();
    if (!Array.isArray(missing)) {
      return describeFailure("Die Prüfung der Compose-Datei", missing);
    }
    if (forcePull || missing.length > 0) {
      this.emit(forcePull ? "Images werden gezogen …" : `Fehlende Images werden gezogen: ${missing.join(", ")}`);
      const pull = await this.compose(["pull"], LONG_TIMEOUT_MS, true);
      if (pull.exitCode !== 0) {
        return describeFailure("Das Ziehen der Images", pull);
      }
    }
    this.emit("Container werden gestartet …");
    const up = await this.compose(["up", "-d"], LONG_TIMEOUT_MS, true);
    return up.exitCode === 0 ? { ok: true, message: "Gestartet." } : describeFailure("Der Start", up);
  }

  start(): Promise<ActionResult> {
    return this.exclusive(async () => {
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      if (!this.isInstalled()) {
        return { ok: false, error: "Der lokale Server ist noch nicht eingerichtet. Zuerst «Installieren» wählen." };
      }
      const result = await this.bringUp(false);
      const url = this.publicUrl();
      return result.ok && url !== null
        ? { ok: true, message: `Gestartet. Der Server ist nach kurzer Zeit unter ${url} erreichbar.` }
        : result;
    });
  }

  stop(): Promise<ActionResult> {
    return this.exclusive(async () => {
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      if (!this.isInstalled()) {
        return { ok: false, error: "Der lokale Server ist noch nicht eingerichtet." };
      }
      const stop = await this.compose(["stop"], LONG_TIMEOUT_MS, true);
      return stop.exitCode === 0 ? { ok: true, message: "Gestoppt. Die Daten bleiben erhalten." } : describeFailure("Das Stoppen", stop);
    });
  }

  private async psSummary(): Promise<StackSummary | null> {
    const ps = await this.compose(["ps", "--all", "--format", "json"], STATUS_TIMEOUT_MS);
    if (ps.exitCode !== 0) {
      return null;
    }
    const parsed = parseComposePs(ps.stdout);
    return parsed.ok ? summarizeStack(parsed.services) : null;
  }

  async status(): Promise<StatusResult> {
    if (!this.isInstalled()) {
      return {
        ok: true,
        status: { ...summarizeStack([]), installed: false, url: null },
      };
    }
    const ps = await this.compose(["ps", "--all", "--format", "json"], STATUS_TIMEOUT_MS);
    if (ps.exitCode !== 0) {
      const failure = describeFailure("Die Statusabfrage", ps);
      return { ok: false, error: failure.ok ? "Unbekannter Fehler." : failure.error };
    }
    const parsed = parseComposePs(ps.stdout);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    return { ok: true, status: { ...summarizeStack(parsed.services), installed: true, url: this.publicUrl() } };
  }

  async logs(lines: number): Promise<LogsResult> {
    if (!this.isInstalled()) {
      return { ok: false, error: "Der lokale Server ist noch nicht eingerichtet." };
    }
    const count = Math.max(1, Math.min(2000, Math.trunc(lines)));
    const result = await this.compose(["logs", "--no-color", "--tail", String(count)], STATUS_TIMEOUT_MS);
    if (result.exitCode !== 0) {
      const failure = describeFailure("Das Lesen der Logs", result);
      return { ok: false, error: failure.ok ? "Unbekannter Fehler." : failure.error };
    }
    return { ok: true, text: `${result.stdout}${result.stderr}`.trimEnd() };
  }

  /** Setzt `ORCA_VERSION` (1.2.3 oder latest), erneuert die Bundle-Dateien, zieht die Images und startet neu. */
  update(version: string): Promise<ActionResult> {
    return this.exclusive(async () => {
      const wanted = normalizeVersion(version === "" ? "latest" : version);
      if (!/^(latest|\d+\.\d+\.\d+)$/.test(wanted)) {
        return { ok: false, error: `Ungültige Version «${version}» (erwartet: 1.2.3 oder latest).` };
      }
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      if (!this.isInstalled()) {
        return { ok: false, error: "Der lokale Server ist noch nicht eingerichtet." };
      }
      const copyError = this.copyBundle();
      if (copyError !== null) {
        return copyError;
      }
      const before = readFileSync(this.envPath, "utf8");
      writeFileSync(this.envPath, setEnvValue(before, "ORCA_VERSION", wanted), "utf8");
      const result = await this.bringUp(true);
      if (!result.ok) {
        // Ein fehlgeschlagener Pull soll die laufende Version nicht verstellen.
        const previous = getEnvValue(before, "ORCA_VERSION");
        if (previous !== null) {
          writeFileSync(this.envPath, setEnvValue(readFileSync(this.envPath, "utf8"), "ORCA_VERSION", previous), "utf8");
        }
        return result;
      }
      return { ok: true, message: `Aktualisiert auf ${wanted}.` };
    });
  }

  /** `down`; mit `purge` auch die Volumes (Datenbank, Dateien, Zertifikate). Die Rückfrage stellt der Aufrufer. */
  uninstall(purge: boolean): Promise<ActionResult> {
    return this.exclusive(async () => {
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      if (!this.isInstalled()) {
        return { ok: false, error: "Der lokale Server ist nicht eingerichtet." };
      }
      const down = await this.compose(purge ? ["down", "--volumes"] : ["down"], LONG_TIMEOUT_MS, true);
      if (down.exitCode !== 0) {
        return describeFailure("Das Entfernen", down);
      }
      return {
        ok: true,
        message: purge
          ? "Container und Volumes sind gelöscht."
          : "Container sind entfernt, die Daten (Volumes) bleiben erhalten.",
      };
    });
  }

  /** `docker login ghcr.io -u <benutzer> --password-stdin`; das Token geht nur über stdin. */
  login(user: string, token: string): Promise<ActionResult> {
    return this.exclusive(async () => {
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(user)) {
        return { ok: false, error: "Ungültiger GitHub-Benutzername." };
      }
      if (token === "" || /[\r\n]/.test(token)) {
        return { ok: false, error: "Bitte ein Token ohne Zeilenumbruch eingeben." };
      }
      mkdirSync(this.deps.serverDir, { recursive: true });
      this.emit(`docker login ${REGISTRY_HOST} -u ${user} --password-stdin`);
      const result = await this.deps.runner.run(DOCKER, ["login", REGISTRY_HOST, "-u", user, "--password-stdin"], {
        cwd: this.deps.serverDir,
        input: `${token}\n`,
        timeoutMs: SHORT_TIMEOUT_MS * 3,
      });
      if (result.exitCode === 0) {
        return { ok: true, message: `Bei ${REGISTRY_HOST} angemeldet.` };
      }
      if (result.failure === undefined && !isDaemonError(`${result.stderr}${result.stdout}`)) {
        return { ok: false, error: "Die Anmeldung wurde abgelehnt. Benutzername und Token (Berechtigung read:packages) prüfen." };
      }
      return describeFailure("Die Anmeldung", result);
    });
  }
}
