import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { t } from "../i18n/index.js";
import { parseComposePs, summarizeStack, type StackSummary } from "./compose-status.js";
import {
  buildPublicUrl,
  defaultConfig,
  normalizeVersion,
  type LocalServerConfig,
} from "./config.js";
import { applyConfig, buildEnv, getEnvValue, readConfig, setEnvValue } from "./env-file.js";
import type { CommandRunner, RunResult } from "./runner.js";

/** Files of the server bundle that are copied into the local server folder. */
export const BUNDLE_FILES = ["docker-compose.yml", ".env.example", "Caddyfile"] as const;
/** Extensions of the image file (`docker save`, possibly gzip). */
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

/** Result of `loadImage`: the version of the loaded server image (1.2.3). */
export type LoadImageResult = { ok: true; message: string; version: string } | { ok: false; error: string };

export type DockerCheck = { ok: true; version: string } | { ok: false; error: string };

export interface ServerStatus extends StackSummary {
  installed: boolean;
  /** Without `installed` there is no address. */
  url: string | null;
  /** Setup code for the first-time setup in the browser (`ORCA_SETUP_TOKEN` from `.env`), or `null`. */
  setupToken: string | null;
}

export type StatusResult = { ok: true; status: ServerStatus } | { ok: false; error: string };
export type LogsResult = { ok: true; text: string } | { ok: false; error: string };

export interface ManagerDeps {
  runner: CommandRunner;
  /** Folder with the bundle files (app resources or dist/server-bundle). */
  bundleDir: string;
  /** Working folder of the stack (`<userData>/server`). */
  serverDir: string;
  /** `app.getVersion()` */
  appVersion: string;
  /** Progress lines (output of docker). */
  onOutput?: (line: string) => void;
  /** Returns the database password (hex); replaceable in tests. */
  randomPassword?: () => string;
}

/** Does docker report that the daemon is not running? */
export function isDaemonError(text: string): boolean {
  return /cannot connect to the docker daemon|error during connect|is the docker daemon running|docker daemon is not running|pipe\/docker_engine|docker\.sock/i.test(
    text,
  );
}

/** Hint for Rancher Desktop: the app needs dockerd (moby); in containerd mode there is no Docker daemon. */
export function rancherHint(): string {
  return t("manager.rancherHint");
}

/** Message for an unresponsive daemon, with the error output of "docker info" (if any) and hints. */
export function daemonMessage(infoError: string): string {
  const detail = tail(infoError, 400);
  // "zugriff verweigert" matches the German output of a localized Docker/Windows; it is not UI text.
  const hints = /permission denied|zugriff verweigert|access is denied/i.test(infoError) ? t("manager.daemonPermission") : "";
  const info = detail === "" ? "" : t("manager.daemonInfoError", { detail });
  return `${t("manager.daemonNotRunning")}${info}${hints} ${rancherHint()}`;
}

function tail(text: string, maxChars = 800): string {
  const trimmed = text.trim();
  return trimmed.length > maxChars ? `…${trimmed.slice(trimmed.length - maxChars)}` : trimmed;
}

function describeFailure(step: string, result: RunResult): ActionResult {
  const text = `${result.stderr}\n${result.stdout}`;
  if (result.failure === "not-found") {
    return { ok: false, error: t("manager.dockerNotFound", { url: DOCKER_INSTALL_URL }) };
  }
  if (result.failure === "timeout") {
    return { ok: false, error: t("manager.timedOut", { step }) };
  }
  if (isDaemonError(text)) {
    return { ok: false, error: daemonMessage(result.stderr) };
  }
  const detail = tail(result.stderr !== "" ? result.stderr : result.stdout);
  const code = result.exitCode === null ? null : String(result.exitCode);
  let error: string;
  if (code === null) {
    error = detail === "" ? t("manager.failed", { step }) : t("manager.failedDetail", { step, detail });
  } else {
    error = detail === "" ? t("manager.failedCode", { step, code }) : t("manager.failedCodeDetail", { step, code, detail });
  }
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

  /** The saved settings, or `null` if nothing is set up yet. */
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

  /** Only one modifying operation at a time. */
  private async exclusive(action: () => Promise<ActionResult>): Promise<ActionResult> {
    if (this.busy) {
      return { ok: false, error: t("manager.busy") };
    }
    this.busy = true;
    try {
      return await action();
    } finally {
      this.busy = false;
    }
  }

  /** Checks Docker, Compose v2 and the daemon. */
  async checkDocker(): Promise<DockerCheck> {
    const version = await this.docker(["--version"], SHORT_TIMEOUT_MS);
    if (version.failure === "not-found") {
      return { ok: false, error: t("manager.dockerNotFoundLong", { url: DOCKER_INSTALL_URL }) };
    }
    if (version.exitCode !== 0) {
      return { ok: false, error: t("manager.dockerNoVersion") };
    }
    const composeVersion = await this.docker(["compose", "version"], SHORT_TIMEOUT_MS);
    if (composeVersion.exitCode !== 0) {
      return { ok: false, error: t("manager.composeMissing") };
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

  /** Copies the bundle files into the server folder (overwrites existing ones). */
  private copyBundle(): ActionResult | null {
    mkdirSync(this.deps.serverDir, { recursive: true });
    for (const name of BUNDLE_FILES) {
      const source = join(this.deps.bundleDir, name);
      if (!existsSync(source)) {
        return { ok: false, error: t("manager.bundleFileMissing", { name, dir: this.deps.bundleDir }) };
      }
      copyFileSync(source, join(this.deps.serverDir, name));
    }
    return null;
  }

  private newPassword(): string {
    return this.deps.randomPassword?.() ?? randomBytes(24).toString("hex");
  }

  /** The setup code from `.env`, if set up and present. */
  setupToken(): string | null {
    if (!this.isInstalled()) {
      return null;
    }
    const value = getEnvValue(readFileSync(this.envPath, "utf8"), "ORCA_SETUP_TOKEN");
    return value === null || value === "" ? null : value;
  }

  /**
   * Sets up the server: copies the files and creates `.env` (with a random password and setup code). An
   * existing `.env` is kept (password!); only the settings are updated.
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
        return { ok: true, message: t("manager.settingsUpdated") };
      }
      const template = readFileSync(join(this.deps.serverDir, ".env.example"), "utf8");
      writeFileSync(this.envPath, buildEnv(template, config, this.newPassword(), this.newPassword()), { encoding: "utf8", mode: 0o600 });
      return { ok: true, message: t("manager.installed", { version: config.version, url: buildPublicUrl(config) }) };
    });
  }

  /** Saves changed settings; with `apply` a running stack is re-applied with `up -d`. */
  saveConfig(config: LocalServerConfig, apply: boolean): Promise<ActionResult> {
    return this.exclusive(async () => {
      if (!this.isInstalled()) {
        return { ok: false, error: t("manager.notSetUpYet") };
      }
      writeFileSync(this.envPath, applyConfig(readFileSync(this.envPath, "utf8"), config), "utf8");
      if (!apply) {
        return { ok: true, message: t("manager.settingsSavedNextStart") };
      }
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      const ps = await this.psSummary();
      if (ps === null || ps.phase === "stopped") {
        return { ok: true, message: t("manager.settingsSavedNextStart") };
      }
      const started = await this.bringUp();
      return started.ok ? { ok: true, message: t("manager.settingsSavedApplied") } : started;
    });
  }

  /** Images of the Compose project that are missing locally. */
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
   * `up -d`. Missing images are pulled first: the server image from GHCR (public, no sign-in, multi-arch), PostgreSQL
   * and Caddy from Docker Hub. Without internet access the server image can be loaded from the release file instead.
   */
  private async bringUp(): Promise<ActionResult> {
    const missing = await this.missingImages();
    if (!Array.isArray(missing)) {
      return describeFailure(t("manager.stepComposeCheck"), missing);
    }
    for (const image of missing) {
      this.emit(t("manager.pullingImage", { image }));
      const pull = await this.docker(["pull", image], LONG_TIMEOUT_MS, true);
      if (pull.exitCode !== 0) {
        const failure = describeFailure(t("manager.stepPull", { image }), pull);
        // The server image also comes as a file on the release (offline).
        return !failure.ok && SERVER_IMAGE_PATTERN.test(image) ? { ok: false, error: `${failure.error} ${t("manager.serverImageOffline", { image })}` } : failure;
      }
    }
    this.emit(t("manager.startingContainers"));
    const up = await this.compose(["up", "-d"], LONG_TIMEOUT_MS, true);
    return up.exitCode === 0 ? { ok: true, message: t("manager.started") } : describeFailure(t("manager.stepStart"), up);
  }

  /** Loads the image file with `docker load -i` and returns the version of the server image it contains. */
  private async importImage(file: string): Promise<LoadImageResult> {
    if (file.trim() === "") {
      return { ok: false, error: t("manager.imageChooseFirst") };
    }
    if (!IMAGE_FILE_PATTERN.test(file)) {
      return { ok: false, error: t("manager.imageBadExtension") };
    }
    if (!existsSync(file)) {
      return { ok: false, error: t("manager.imageNotFound", { file }) };
    }
    this.emit(t("manager.loadingImageFile"));
    const result = await this.docker(["load", "-i", file], LONG_TIMEOUT_MS, true);
    if (result.exitCode !== 0) {
      const failure = describeFailure(t("manager.stepLoadImage"), result);
      return failure.ok ? { ok: false, error: t("errors.unknown") } : { ok: false, error: failure.error };
    }
    const match = LOADED_SERVER_IMAGE.exec(`${result.stdout}\n${result.stderr}`);
    if (match === null) {
      return {
        ok: false,
        error: t("manager.imageNoServer"),
      };
    }
    const version = normalizeVersion(match[2] ?? "");
    if (!/^\d+\.\d+\.\d+$/.test(version)) {
      return { ok: false, error: t("manager.imageBadVersion", { version: match[2] ?? "" }) };
    }
    return { ok: true, message: t("manager.imageLoaded", { name: match[1] ?? "orca-server", version }), version };
  }

  /** Loads the image file. The settings do not change (that is what `update` is for). */
  async loadImage(file: string): Promise<LoadImageResult> {
    if (this.busy) {
      return { ok: false, error: t("manager.busy") };
    }
    this.busy = true;
    try {
      // The working folder must exist to start docker (loading is possible before setup).
      mkdirSync(this.deps.serverDir, { recursive: true });
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker.ok ? { ok: false, error: t("errors.unknown") } : { ok: false, error: docker.error };
      }
      const loaded = await this.importImage(file);
      if (!loaded.ok) {
        return loaded;
      }
      const config = this.readConfig();
      if (config !== null && config.version !== loaded.version) {
        return {
          ...loaded,
          message: `${loaded.message} ${t("manager.imageVersionMismatch", { current: config.version, loaded: loaded.version })}`,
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
        return { ok: false, error: t("manager.notSetUpStart") };
      }
      const result = await this.bringUp();
      const url = this.publicUrl();
      return result.ok && url !== null
        ? { ok: true, message: t("manager.startedAt", { url }) }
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
        return { ok: false, error: t("manager.notSetUpYet") };
      }
      const stop = await this.compose(["stop"], LONG_TIMEOUT_MS, true);
      return stop.exitCode === 0 ? { ok: true, message: t("manager.stopped") } : describeFailure(t("manager.stepStop"), stop);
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
      const failure = describeFailure(t("manager.stepStatus"), ps);
      return { ok: false, error: failure.ok ? t("errors.unknown") : failure.error };
    }
    const parsed = parseComposePs(ps.stdout);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    return { ok: true, status: { ...summarizeStack(parsed.services), installed: true, url: this.publicUrl(), setupToken: this.setupToken() } };
  }

  async logs(lines: number): Promise<LogsResult> {
    if (!this.isInstalled()) {
      return { ok: false, error: t("manager.notSetUpYet") };
    }
    const count = Math.max(1, Math.min(2000, Math.trunc(lines)));
    const result = await this.compose(["logs", "--no-color", "--tail", String(count)], STATUS_TIMEOUT_MS);
    if (result.exitCode !== 0) {
      const failure = describeFailure(t("manager.stepLogs"), result);
      return { ok: false, error: failure.ok ? t("errors.unknown") : failure.error };
    }
    return { ok: true, text: `${result.stdout}${result.stderr}`.trimEnd() };
  }

  /**
   * Updates from a new image file: loads it, sets `ORCA_VERSION` to the image version, refreshes
   * the bundle files and restarts.
   */
  update(file: string): Promise<ActionResult> {
    return this.exclusive(async () => {
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      if (!this.isInstalled()) {
        return { ok: false, error: t("manager.notSetUpYet") };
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
        // A failed start must not change the configured version.
        const previous = getEnvValue(before, "ORCA_VERSION");
        if (previous !== null) {
          writeFileSync(this.envPath, setEnvValue(readFileSync(this.envPath, "utf8"), "ORCA_VERSION", previous), "utf8");
        }
        return result;
      }
      return { ok: true, message: t("manager.updated", { version: loaded.version }) };
    });
  }

  /** `down`; with `purge` also the volumes (database, files, certificates). The caller asks for confirmation. */
  uninstall(purge: boolean): Promise<ActionResult> {
    return this.exclusive(async () => {
      const docker = await this.requireDocker();
      if (docker !== null) {
        return docker;
      }
      if (!this.isInstalled()) {
        return { ok: false, error: t("manager.notSetUp") };
      }
      const down = await this.compose(purge ? ["down", "--volumes"] : ["down"], LONG_TIMEOUT_MS, true);
      if (down.exitCode !== 0) {
        return describeFailure(t("manager.stepRemove"), down);
      }
      return {
        ok: true,
        message: purge
          ? t("manager.purged")
          : t("manager.removed"),
      };
    });
  }
}
