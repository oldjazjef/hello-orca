import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HostCapability } from "@orca/protocol";
import { z } from "zod";
import { CliError } from "./errors.js";

export const DEFAULT_RUNNER_IMAGE = "orca-runner";

/** Ein beigetretener Server (FR-SRV-10: pro Server-URL ein Eintrag, damit mehrere Instanzen möglich sind). */
export const InstanceConfig = z.object({
  serverUrl: z.url(),
  hostId: z.uuid(),
  /** Langlebiges Token; die Datei hat deshalb den Modus 0600. */
  hostToken: z.string().min(1),
  name: z.string(),
  workspaceId: z.uuid().optional(),
  /** Eigene Capabilities des Besitzers (FR-HOST-03b), z. B. `gpu`. Die Datei darf von Hand ergänzt werden. */
  capabilities: z.array(HostCapability).default([]),
  runnerImage: z.string().min(1).default(DEFAULT_RUNNER_IMAGE),
  /**
   * Zusätzliche `docker run --security-opt` je Runner, z. B. `seccomp=unconfined`, damit die Sandbox der Codex-CLI
   * (bubblewrap) im Container Namensräume anlegen darf. Schwächt die Abschottung des Runners; nur bewusst setzen.
   */
  runnerSecurityOpts: z.array(z.string().min(1).regex(/^[a-z][a-z-]*(?:[=:].+)?$/)).default([]),
});
export type InstanceConfig = z.infer<typeof InstanceConfig>;

const ConfigFile = z.object({
  version: z.literal(1),
  instances: z.record(z.string(), InstanceConfig),
});
type ConfigFile = z.infer<typeof ConfigFile>;

/** Normalisiert eine Server-URL zum Schlüssel (nur Origin, kleingeschrieben, ohne Schrägstrich am Ende). */
export function normalizeServerUrl(value: string): string {
  if (!URL.canParse(value)) {
    throw new CliError(`Ungültige Server-Adresse: ${value}`);
  }
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new CliError(`Die Server-Adresse muss mit https:// (oder http:// im lokalen Netz) beginnen: ${value}`);
  }
  return url.origin;
}

/** Standardordner der Konfiguration: `$ORCA_HOST_CONFIG_DIR`, sonst `$XDG_CONFIG_HOME/orca-host`, sonst `~/.config/orca-host`. */
export function defaultConfigDir(env: Readonly<Record<string, string | undefined>> = process.env, home: string = homedir()): string {
  const explicit = env["ORCA_HOST_CONFIG_DIR"];
  if (explicit !== undefined && explicit !== "") {
    return explicit;
  }
  const xdg = env["XDG_CONFIG_HOME"];
  return join(xdg !== undefined && xdg !== "" ? xdg : join(home, ".config"), "orca-host");
}

/** Dateiname der Laufzeitinformationen (Status) eines Servers im Konfigurationsordner. */
export function stateFileName(serverUrl: string): string {
  return `state-${createHash("sha256").update(normalizeServerUrl(serverUrl)).digest("hex").slice(0, 12)}.json`;
}

/** Liest und schreibt `config.json` (Modus 0600, Ordner 0700). */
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
      throw new CliError(`Die Konfiguration ${this.filePath} ist kein gültiges JSON.`);
    }
    const parsed = ConfigFile.safeParse(raw);
    if (!parsed.success) {
      throw new CliError(`Die Konfiguration ${this.filePath} ist ungültig: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    }
    return parsed.data;
  }

  /** Speichert (oder ersetzt) den Eintrag für den Server atomar mit Modus 0600. */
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

  /** Der Eintrag zu `serverUrl`; ohne Angabe der einzige vorhandene (bei mehreren ist `--server` nötig). */
  select(serverUrl: string | undefined): InstanceConfig {
    const all = this.instances();
    if (serverUrl !== undefined) {
      const found = this.load().instances[normalizeServerUrl(serverUrl)];
      if (found === undefined) {
        throw new CliError(`Kein Eintrag für ${serverUrl}. Bitte zuerst mit \`orca-host join <link>\` beitreten.`);
      }
      return found;
    }
    const [only, ...others] = all;
    if (only === undefined) {
      throw new CliError("Dieser Host ist noch keiner Instanz beigetreten. Bitte zuerst `orca-host join <link>` ausführen.");
    }
    if (others.length > 0) {
      throw new CliError(`Es gibt mehrere Instanzen (${all.map((i) => i.serverUrl).join(", ")}). Bitte mit --server <url> wählen.`);
    }
    return only;
  }
}
