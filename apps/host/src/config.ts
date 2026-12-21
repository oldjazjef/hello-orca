import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HostCapability } from "@orca/protocol";
import { z } from "zod";
import { CliError } from "./errors.js";

export const DEFAULT_RUNNER_IMAGE = "orca-runner";

/** A joined server (FR-SRV-10: one entry per server URL so that several instances are possible). */
export const InstanceConfig = z.object({
  serverUrl: z.url(),
  hostId: z.uuid(),
  /** Long-lived token; the file therefore has mode 0600. */
  hostToken: z.string().min(1),
  name: z.string(),
  workspaceId: z.uuid().optional(),
  /** The owner's own capabilities (FR-HOST-03b), e.g. `gpu`. The file may be extended by hand. */
  capabilities: z.array(HostCapability).default([]),
  runnerImage: z.string().min(1).default(DEFAULT_RUNNER_IMAGE),
  /**
   * Additional `docker run --security-opt` per runner, e.g. `seccomp=unconfined`, so that the Codex CLI sandbox
   * (bubblewrap) may create namespaces in the container. Weakens the runner's isolation; only set deliberately.
   */
  runnerSecurityOpts: z.array(z.string().min(1).regex(/^[a-z][a-z-]*(?:[=:].+)?$/)).default([]),
  /**
   * Folders of this host that knowledge connectors may read (e.g. an Obsidian vault): absolute paths. A connector gets a folder only
   * if it lies inside one of these (symbolic links resolved) and then only read-only. Empty (default) = connectors read no host folders.
   */
  connectorRoots: z.array(z.string().min(1)).default([]),
});
export type InstanceConfig = z.infer<typeof InstanceConfig>;

const ConfigFile = z.object({
  version: z.literal(1),
  instances: z.record(z.string(), InstanceConfig),
});
type ConfigFile = z.infer<typeof ConfigFile>;

/** Normalizes a server URL into the key (origin only, lowercase, without trailing slash). */
export function normalizeServerUrl(value: string): string {
  if (!URL.canParse(value)) {
    throw new CliError(`Invalid server address: ${value}`);
  }
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new CliError(`The server address must start with https:// (or http:// on the local network): ${value}`);
  }
  return url.origin;
}

/** Default folder of the configuration: `$ORCA_HOST_CONFIG_DIR`, otherwise `$XDG_CONFIG_HOME/orca-host`, otherwise `~/.config/orca-host`. */
export function defaultConfigDir(env: Readonly<Record<string, string | undefined>> = process.env, home: string = homedir()): string {
  const explicit = env["ORCA_HOST_CONFIG_DIR"];
  if (explicit !== undefined && explicit !== "") {
    return explicit;
  }
  const xdg = env["XDG_CONFIG_HOME"];
  return join(xdg !== undefined && xdg !== "" ? xdg : join(home, ".config"), "orca-host");
}

/** File name of the runtime information (status) of a server in the configuration folder. */
export function stateFileName(serverUrl: string): string {
  return `state-${createHash("sha256").update(normalizeServerUrl(serverUrl)).digest("hex").slice(0, 12)}.json`;
}

/** Reads and writes `config.json` (mode 0600, folder 0700). */
export class ConfigStore {
  constructor(readonly dir: string = defaultConfigDir()) {}

  get filePath(): string {
    return join(this.dir, "config.json");
  }

  load(): ConfigFile {
    if (!existsSync(this.filePath)) {
      return { version: 1, instances: {} };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.filePath, "utf8"));
    } catch {
      throw new CliError(`The configuration ${this.filePath} is not valid JSON.`);
    }
    const parsed = ConfigFile.safeParse(raw);
    if (!parsed.success) {
      throw new CliError(`The configuration ${this.filePath} is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    }
    return parsed.data;
  }

  /** Saves (or replaces) the entry for the server atomically with mode 0600. */
  save(instance: InstanceConfig): void {
    const file = this.load();
    const key = normalizeServerUrl(instance.serverUrl);
    const next: ConfigFile = { version: 1, instances: { ...file.instances, [key]: { ...instance, serverUrl: key } } };
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${this.filePath}.${String(process.pid)}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, this.filePath);
  }

  instances(): InstanceConfig[] {
    return Object.values(this.load().instances);
  }

  /** The entry for `serverUrl`; without it the only existing one (with several, `--server` is required). */
  select(serverUrl: string | undefined): InstanceConfig {
    const all = this.instances();
    if (serverUrl !== undefined) {
      const found = this.load().instances[normalizeServerUrl(serverUrl)];
      if (found === undefined) {
        throw new CliError(`No entry for ${serverUrl}. Please join first with \`orca-host join <link>\`.`);
      }
      return found;
    }
    const [only, ...others] = all;
    if (only === undefined) {
      throw new CliError("This host has not joined an instance yet. Please run `orca-host join <link>` first.");
    }
    if (others.length > 0) {
      throw new CliError(`There are several instances (${all.map((i) => i.serverUrl).join(", ")}). Please choose with --server <url>.`);
    }
    return only;
  }
}
