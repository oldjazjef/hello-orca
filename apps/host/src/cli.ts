import { parseArgs } from "node:util";
import { type CommandContext, joinCommand, runCommand, statusCommand } from "./commands.js";
import { CliError } from "./errors.js";

export const USAGE = `orca-host – verbindet diese Maschine mit einer hello-orca-Instanz

Aufruf:
  orca-host join <link> [--name <name>] [--capability <name[=version]>]... [--image <image>] [--security-opt <opt>]...
      Tritt einer Instanz bei (Link aus dem Web-UI unter «Hosts»). --security-opt geht an jeden Runner
      (docker run), z. B. seccomp=unconfined für die Sandbox der Codex-CLI.
  orca-host run [--server <url>]
      Verbindet sich mit der Instanz und führt Runner-Container aus.
  orca-host status
      Zeigt beigetretene Instanzen, Verbindungsstand und Docker.
  orca-host --help | --version

Umgebung: ORCA_HOST_CONFIG_DIR überschreibt den Konfigurationsordner (Standard ~/.config/orca-host).`;

export interface ParsedCommand {
  readonly command: "join" | "run" | "status" | "help" | "version";
  readonly link?: string;
  readonly name?: string;
  readonly server?: string;
  readonly image?: string;
  readonly capabilities: readonly string[];
  readonly securityOpts?: readonly string[];
}

/** Parst die Argumente typisiert mit `node:util.parseArgs`; Fehler werden zu `CliError`. */
export function parseCli(argv: readonly string[]): ParsedCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        name: { type: "string" },
        server: { type: "string" },
        image: { type: "string" },
        capability: { type: "string", multiple: true },
        "security-opt": { type: "string", multiple: true },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (error) {
    throw new CliError(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
  }
  const { values, positionals } = parsed;
  const capabilities = values.capability ?? [];
  if (values.help === true) {
    return { command: "help", capabilities };
  }
  if (values.version === true) {
    return { command: "version", capabilities };
  }
  const [command, ...rest] = positionals;
  const optional = {
    ...(values.name === undefined ? {} : { name: values.name }),
    ...(values.server === undefined ? {} : { server: values.server }),
    ...(values.image === undefined ? {} : { image: values.image }),
  };
  switch (command) {
    case "join": {
      const [link, ...extra] = rest;
      if (link === undefined || extra.length > 0) {
        throw new CliError(`join erwartet genau einen Link.\n\n${USAGE}`);
      }
      return { command: "join", link, capabilities, securityOpts: values["security-opt"] ?? [], ...optional };
    }
    case "run":
    case "status":
      if (rest.length > 0) {
        throw new CliError(`Unerwartetes Argument «${rest[0] ?? ""}».\n\n${USAGE}`);
      }
      return { command, capabilities, ...optional };
    case undefined:
      return { command: "help", capabilities };
    default:
      throw new CliError(`Unbekannter Befehl «${command}».\n\n${USAGE}`);
  }
}

export async function main(argv: readonly string[], context: CommandContext, signal: AbortSignal, version: string): Promise<void> {
  const command = parseCli(argv);
  switch (command.command) {
    case "help":
      context.io.out(USAGE);
      return;
    case "version":
      context.io.out(version);
      return;
    case "join":
      await joinCommand(context, { link: command.link ?? "", name: command.name, capabilities: command.capabilities, image: command.image, securityOpts: command.securityOpts ?? [] });
      return;
    case "run":
      await runCommand(context, { server: command.server }, signal);
      return;
    case "status":
      await statusCommand(context);
      return;
  }
}
