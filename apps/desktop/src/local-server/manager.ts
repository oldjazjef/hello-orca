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
/** Endungen der Image-Datei (`docker save`, ggf. gzip). */
export const IMAGE_FILE_PATTERN = /\.(tar\.gz|tgz|tar)$/i;

const DOCKER = "docker";
const SHORT_TIMEOUT_MS = 20_000;
const STATUS_TIMEOUT_MS = 30_000;
const LONG_TIMEOUT_MS = 30 * 60_000;

const DOCKER_INSTALL_URL = "https://docs.docker.com/get-docker/";
const SERVER_IMAGE_PATTERN = /(^|\/)orca-server:/;
const LOADED_SERVER_IMAGE = /^Loaded image:\s*(\S*orca-server):(\S+)\s*$/m;

export type ActionResult =
  | { ok: true; message: string }
  | { ok: false; error: string; hint?: string };

/** Ergebnis von `loadImage`: die Version des geladenen Server-Images (1.2.3). */
export type LoadImageResult = { ok: true; message: string; version: string } | { ok: false; error: string };

export type DockerCheck = { ok: true; version: string } | { ok: false; error: string };

export interface ServerStatus extends StackSummary {
  installed: boolean;
  /** Fehlt `installed`, gibt es keine Adresse. */
  url: string | null;
  /** Setup-Code für die Ersteinrichtung im Browser (`ORCA_SETUP_TOKEN` aus `.env`), oder `null`. */
  setupToken: string | null;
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

/** Meldet docker, dass der Daemon nicht läuft? */
export function isDaemonError(text: string): boolean {
  return /cannot connect to the docker daemon|error during connect|is the docker daemon running|docker daemon is not running|pipe\/docker_engine|docker\.sock/i.test(
    text,
  );
}

const DAEMON_MESSAGE = "Der Docker-Daemon antwortet nicht. Die Docker-Engine starten (Docker Desktop, Rancher Desktop oder dockerd) und warten, bis sie bereit ist.";

/** Hinweis für Rancher Desktop: Die App braucht dockerd (moby), im containerd-Modus gibt es keinen Docker-Daemon. */
export const RANCHER_HINT =
  "Rancher Desktop: unter Preferences > Container Engine «dockerd (moby)» wählen und warten, bis Rancher Desktop bereit ist (im containerd-Modus gibt es keinen Docker-Daemon).";

/** Meldung bei nicht antwortendem Daemon, mit der Fehlerausgabe von «docker info» (falls vorhanden) und Hinweisen. */
export function daemonMessage(infoError: string): string {
  const detail = tail(infoError, 400);
  const hints = /permission denied|zugriff verweigert|access is denied/i.test(infoError)
    ? " Keine Rechte auf den Docker-Socket bzw. die Pipe: Benutzer zur Gruppe docker (Linux) bzw. docker-users (Docker Desktop) hinzufügen und neu anmelden."
    : "";
  return `${DAEMON_MESSAGE}${detail === "" ? "" : ` Fehler von «docker info»: ${detail}`}${hints} ${RANCHER_HINT}`;
}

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
    return { ok: false, error: daemonMessage(result.stderr) };
  }
  const detail = tail(result.stderr !== "" ? result.stderr : result.stdout);
  const error = `${step} ist fehlgeschlagen${result.exitCode === null ? "" : ` (Exit-Code ${String(result.exitCode)})`}${detail === "" ? "." : `: ${detail}`}`;
  return { ok: false, error };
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
      return { ok: false, error: `Docker wurde nicht gefunden. Docker Desktop oder Rancher Desktop mit dockerd (Windows, macOS) bzw. Docker Engine (Linux) installieren: ${DOCKER_INSTALL_URL}` };
    }
    if (version.exitCode !== 0) {
      return { ok: false, error: "Docker ist installiert, antwortet aber nicht auf «docker --version»." };
    }
    const composeVersion = await this.docker(["compose", "version"], SHORT_TIMEOUT_MS);
    if (composeVersion.exitCode !== 0) {
      return { ok: false, error: "«docker compose» (Compose v2) fehlt. Die Docker-Engine aktualisieren bzw. das Compose-Plugin installieren." };
    }
    const info = await this.docker(["info"], SHORT_TIMEOUT_MS);
    if (info.exitCode !== 0) {
      return { ok: false, error: daemonMessage(info.stderr !== "" ? info.stderr : info.stdout) };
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

  /** Der Setup-Code aus `.env`, falls eingerichtet und gesetzt. */
  setupToken(): string | null {
    if (!this.isInstalled()) {
      return null;
    }
    const value = getEnvValue(readFileSync(this.envPath, "utf8"), "ORCA_SETUP_TOKEN");
    return value === null || value === "" ? null : value;
  }

  /**
   * Richtet den Server ein: kopiert die Dateien und erzeugt `.env` (mit zufälligem Passwort und Setup-Code). Eine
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
      writeFileSync(this.envPath, buildEnv(template, config, this.newPassword(), this.newPassword()), { encoding: "utf8", mode: 0o600 });
      return { ok: true, message: `Eingerichtet (Version ${config.version}, Adresse ${buildPublicUrl(config)}).` };
    });
  }

  /** Speichert geänderte Einstellungen; mit `apply` wird ein laufender Stack mit `up -d` neu angewendet. */
  saveConfig(config: LocalServerConfig, apply: boolean): Promise<ActionResult> {
    return this.exclusive(async () => {
      if (!this.isInstalled()) {
        return { ok: false, error: "Der lokale Server ist noch nicht eingerichtet." };
      }
      writeFileSync(this.envPath, applyConfig(readFileSync(this.envPath, "utf8"), config), "utf8");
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
      const started = await this.bringUp();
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

  /**
   * `up -d`. Das Server-Image kommt nie aus einer Registry: Fehlt es, wird auf die Image-Datei verwiesen.
   * Fehlende öffentliche Images (PostgreSQL, Caddy) werden vorher gezogen.
   */
  private async bringUp(): Promise<ActionResult> {
    const missing = await this.missingImages();
    if (!Array.isArray(missing)) {
      return describeFailure("Die Prüfung der Compose-Datei", missing);
    }
    const serverImage = missing.find((image) => SERVER_IMAGE_PATTERN.test(image));
    if (serverImage !== undefined) {
      return {
        ok: false,
        error:
          `Das Server-Image ${serverImage} ist nicht geladen. Die Image-Datei (orca-server-image-<version>.tar.gz aus dem Release) ` +
          "mit «Image-Datei wählen» und «Image laden» laden.",
      };
    }
    for (const image of missing) {
      this.emit(`Fehlendes Image wird gezogen: ${image}`);
      const pull = await this.docker(["pull", image], LONG_TIMEOUT_MS, true);
      if (pull.exitCode !== 0) {
        return describeFailure(`Das Ziehen von ${image}`, pull);
      }
    }
    this.emit("Container werden gestartet …");
    const up = await this.compose(["up", "-d"], LONG_TIMEOUT_MS, true);
    return up.exitCode === 0 ? { ok: true, message: "Gestartet." } : describeFailure("Der Start", up);
  }

  /** Lädt die Image-Datei mit `docker load -i` und liefert die Version des darin enthaltenen Server-Images. */
  private async importImage(file: string): Promise<LoadImageResult> {
    if (file.trim() === "") {
      return { ok: false, error: "Bitte zuerst die Image-Datei wählen." };
    }
    if (!IMAGE_FILE_PATTERN.test(file)) {
      return { ok: false, error: "Die Datei muss auf .tar.gz oder .tar enden (orca-server-image-<version>.tar.gz aus dem Release)." };
    }
    if (!existsSync(file)) {
      return { ok: false, error: `Die Image-Datei «${file}» wurde nicht gefunden.` };
    }
    this.emit("Image-Datei wird geladen (das kann einige Minuten dauern) …");
    const result = await this.docker(["load", "-i", file], LONG_TIMEOUT_MS, true);
    if (result.exitCode !== 0) {
      const failure = describeFailure("Das Laden der Image-Datei", result);
      return failure.ok ? { ok: false, error: "Unbekannter Fehler." } : { ok: false, error: failure.error };
    }
    const match = LOADED_SERVER_IMAGE.exec(`${result.stdout}\n${result.stderr}`);
    if (match === null) {
      return {
        ok: false,
        error:
          "Die Datei enthält kein orca-server-Image. Benötigt wird orca-server-image-<version>.tar.gz " +
          "(orca-host-images-<version>.tar.gz gehört auf die Host-Maschinen).",
      };
    }
    const version = normalizeVersion(match[2] ?? "");
    if (!/^\d+\.\d+\.\d+$/.test(version)) {
      return { ok: false, error: `Das Image trägt die Version «${match[2] ?? ""}» (erwartet: 1.2.3).` };
    }
    return { ok: true, message: `Image geladen: ${match[1] ?? "orca-server"}:${version}.`, version };
  }

  /** Lädt die Image-Datei. Die Einstellungen ändern sich dabei nicht (dafür gibt es `update`). */
  async loadImage(file: string): Promise<LoadImageResult> {
    if (this.busy) {
      return { ok: false, error: "Es läuft bereits ein Vorgang. Bitte warten, bis er beendet ist." };
    }
    this.busy = true;
    try {
      // Der Arbeitsordner muss für den Start von docker existieren (das Laden ist schon vor der Einrichtung möglich).
      mkdirSync(this.deps.serverDir, { recursive: true });
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker.ok ? { ok: false, error: "Unbekannter Fehler." } : { ok: false, error: docker.error };
      }
      const loaded = await this.importImage(file);
      if (!loaded.ok) {
        return loaded;
      }
      const config = this.readConfig();
      if (config !== null && config.version !== loaded.version) {
        return {
          ...loaded,
          message: `${loaded.message} Der Server ist auf Version ${config.version} eingestellt; mit «Aktualisieren» auf ${loaded.version} wechseln.`,
        };
      }
      return loaded;
    } finally {
      this.busy = false;
    }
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
      const result = await this.bringUp();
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
        status: { ...summarizeStack([]), installed: false, url: null, setupToken: null },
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
    return { ok: true, status: { ...summarizeStack(parsed.services), installed: true, url: this.publicUrl(), setupToken: this.setupToken() } };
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

  /**
   * Aktualisiert aus einer neuen Image-Datei: lädt sie, setzt `ORCA_VERSION` auf die Version des Images, erneuert
   * die Bundle-Dateien und startet neu.
   */
  update(file: string): Promise<ActionResult> {
    return this.exclusive(async () => {
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      if (!this.isInstalled()) {
        return { ok: false, error: "Der lokale Server ist noch nicht eingerichtet." };
      }
      const loaded = await this.importImage(file);
      if (!loaded.ok) {
        return loaded;
      }
      const copyError = this.copyBundle();
      if (copyError !== null) {
        return copyError;
      }
      const before = readFileSync(this.envPath, "utf8");
      writeFileSync(this.envPath, setEnvValue(before, "ORCA_VERSION", loaded.version), "utf8");
      const result = await this.bringUp();
      if (!result.ok) {
        // Ein fehlgeschlagener Start soll die eingestellte Version nicht verstellen.
        const previous = getEnvValue(before, "ORCA_VERSION");
        if (previous !== null) {
          writeFileSync(this.envPath, setEnvValue(readFileSync(this.envPath, "utf8"), "ORCA_VERSION", previous), "utf8");
        }
        return result;
      }
      return { ok: true, message: `Aktualisiert auf ${loaded.version}.` };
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
}
