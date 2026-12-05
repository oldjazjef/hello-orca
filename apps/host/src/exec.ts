import { execFile } from "node:child_process";

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/** Das Programm wurde nicht gefunden (nicht installiert oder nicht im PATH). */
export class CommandNotFoundError extends Error {
  constructor(public readonly command: string) {
    super(`Programm nicht gefunden: ${command}`);
    this.name = "CommandNotFoundError";
  }
}

export interface CommandOptions {
  readonly timeoutMs?: number;
}

/** Führt ein Programm ohne Shell aus (keine Befehlsinjektion). Ein Exit-Code ungleich 0 ist kein Fehler. */
export type CommandRunner = (command: string, args: readonly string[], options?: CommandOptions) => Promise<CommandResult>;

export const runCommand: CommandRunner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    execFile(command, [...args], { timeout: options.timeoutMs ?? 120_000, maxBuffer: 10 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error === null) {
        resolve({ stdout, stderr, exitCode: 0 });
        return;
      }
      if (error.code === "ENOENT") {
        reject(new CommandNotFoundError(command));
        return;
      }
      if (typeof error.code === "number") {
        resolve({ stdout, stderr, exitCode: error.code });
        return;
      }
      reject(new Error(error.message));
    });
  });
