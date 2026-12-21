import { HOST_CONNECTORS_CAPABILITY, HostCapability } from "@orca/protocol";
import { CommandNotFoundError, type CommandRunner, runCommand } from "./exec.js";

/** CLIs that are detected automatically (FR-HOST-03). */
export const AUTO_DETECTED_CLIS = ["claude", "codex"] as const;

const VERSION_PATTERN = /\d+\.\d+\.\d+(?:[-+][\w.]+)?/;

/** Determines the version of a CLI via `--version`; `undefined` if it is missing or does not respond. */
export async function detectCliVersion(command: string, run: CommandRunner = runCommand): Promise<string | undefined> {
  try {
    const result = await run(command, ["--version"], { timeoutMs: 15_000 });
    if (result.exitCode !== 0) {
      return undefined;
    }
    return VERSION_PATTERN.exec(result.stdout)?.[0] ?? "unknown";
  } catch (error) {
    if (error instanceof CommandNotFoundError) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Automatically detected capabilities (`claude`, `codex`) plus the freely defined ones from the configuration (FR-HOST-03b).
 * On the same name the configured capability wins.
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

/** Capability by which a host tells the server it can run knowledge connectors (hosts without it are "too old"). */
export const CONNECTORS_CAPABILITY: HostCapability = { name: HOST_CONNECTORS_CAPABILITY };

/** The capabilities plus `connectors` (this host runs connectors in their own containers); a configured capability of that name wins. */
export function withConnectors(capabilities: readonly HostCapability[]): HostCapability[] {
  return capabilities.some((capability) => capability.name === HOST_CONNECTORS_CAPABILITY) ? [...capabilities] : [...capabilities, CONNECTORS_CAPABILITY];
}

/** `name` or `name=version` (value of `--capability`); `undefined` if the name is invalid. */
export function parseCapabilityOption(value: string): HostCapability | undefined {
  const separator = value.indexOf("=");
  const name = separator === -1 ? value : value.slice(0, separator);
  const version = separator === -1 ? "" : value.slice(separator + 1);
  const parsed = HostCapability.safeParse(version === "" ? { name } : { name, version });
  return parsed.success ? parsed.data : undefined;
}
