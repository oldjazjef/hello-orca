import { HostCapability } from "@orca/protocol";
import { CommandNotFoundError, type CommandRunner, runCommand } from "./exec.js";

/** CLIs, die automatisch erkannt werden (FR-HOST-03). */
export const AUTO_DETECTED_CLIS = ["claude", "codex"] as const;

const VERSION_PATTERN = /\d+\.\d+\.\d+(?:[-+][\w.]+)?/;

/** Ermittelt die Version einer CLI über `--version`; `undefined`, wenn sie fehlt oder nicht antwortet. */
export async function detectCliVersion(command: string, run: CommandRunner = runCommand): Promise<string | undefined> {
  try {
    const result = await run(command, ["--version"], { timeoutMs: 15_000 });
    if (result.exitCode !== 0) {
      return undefined;
    }
    return VERSION_PATTERN.exec(result.stdout)?.[0] ?? "unbekannt";
  } catch (error) {
    if (error instanceof CommandNotFoundError) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Automatisch erkannte Capabilities (`claude`, `codex`) plus die frei definierten aus der Konfiguration (FR-HOST-03b).
 * Bei gleichem Namen gewinnt die konfigurierte Capability.
 */
export async function collectCapabilities(custom: readonly HostCapability[], run: CommandRunner = runCommand): Promise<HostCapability[]> {
  const detected: HostCapability[] = [];
  for (const name of AUTO_DETECTED_CLIS) {
    const version = await detectCliVersion(name, run);
    if (version !== undefined) {
      detected.push({ name, version });
    }
  }
  const customNames = new Set(custom.map((capability) => capability.name));
  return [...detected.filter((capability) => !customNames.has(capability.name)), ...custom];
}

/** `name` oder `name=version` (Wert von `--capability`); `undefined`, wenn der Name ungültig ist. */
export function parseCapabilityOption(value: string): HostCapability | undefined {
  const separator = value.indexOf("=");
  const name = separator === -1 ? value : value.slice(0, separator);
  const version = separator === -1 ? "" : value.slice(separator + 1);
  const parsed = HostCapability.safeParse(version === "" ? { name } : { name, version });
  return parsed.success ? parsed.data : undefined;
}
