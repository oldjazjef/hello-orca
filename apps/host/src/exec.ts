import { execFile } from "node:child_process";

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

/** The program was not found (not installed or not in the PATH). */
export class CommandNotFoundError extends Error {
  constructor(public readonly command: string) {
    super(`Program not found: ${command}`);
    this.name = "CommandNotFoundError";
  }
}

export interface CommandOptions {
  readonly timeoutMs?: number;
}

/** Runs a program without a shell (no command injection). A non-zero exit code is not an error. */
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
