import { spawn } from "node:child_process";

export interface RunOptions {
  cwd: string;
  /** Written to stdin (e.g. a password); never put on the command line or in the log. */
  input?: string;
  timeoutMs?: number;
  /** Called with stdout/stderr lines as they arrive (progress display). */
  onLine?: (line: string) => void;
}

export interface RunResult {
  /** `null` if the process could not be started or was cancelled. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** `not-found`: program not found; `timeout`: time exceeded; `spawn`: other start error. */
  failure?: "not-found" | "timeout" | "spawn";
}

/** Runs programs with argument lists (never through a shell). Tests replace the implementation. */
export interface CommandRunner {
  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult>;
}

const MAX_CAPTURE = 1_000_000;

function append(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > MAX_CAPTURE ? next.slice(next.length - MAX_CAPTURE) : next;
}

/** Splits incoming chunks into lines. */
function lineSplitter(onLine: ((line: string) => void) | undefined): { push: (chunk: string) => void; flush: () => void } {
  let rest = "";
  return {
    push(chunk: string): void {
      if (onLine === undefined) {
        return;
      }
      rest += chunk;
      const parts = rest.split(/\r\n|\n|\r/);
      rest = parts.pop() ?? "";
      for (const part of parts) {
        if (part.trim() !== "") {
          onLine(part);
        }
      }
    },
    flush(): void {
      if (onLine !== undefined && rest.trim() !== "") {
        onLine(rest);
      }
      rest = "";
    },
  };
}

export class NodeCommandRunner implements CommandRunner {
  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    return new Promise((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;
      let timedOut = false;
      const out = lineSplitter(options.onLine);
      const err = lineSplitter(options.onLine);

      const child = spawn(command, [...args], {
        cwd: options.cwd,
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const timer =
        options.timeoutMs === undefined
          ? null
          : setTimeout(() => {
              timedOut = true;
              child.kill();
            }, options.timeoutMs);

      const finish = (result: RunResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
        }
        out.flush();
        err.flush();
        resolve(result);
      };

      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout = append(stdout, chunk);
        out.push(chunk);
      });
      child.stderr.on("data", (chunk: string) => {
        stderr = append(stderr, chunk);
        err.push(chunk);
      });
      child.stdin.on("error", () => undefined);
      child.on("error", (error: NodeJS.ErrnoException) => {
        finish({ exitCode: null, stdout, stderr, failure: error.code === "ENOENT" ? "not-found" : "spawn" });
      });
      child.on("close", (code) => {
        finish(timedOut ? { exitCode: null, stdout, stderr, failure: "timeout" } : { exitCode: code, stdout, stderr });
      });

      if (options.input !== undefined) {
        child.stdin.write(options.input);
      }
      child.stdin.end();
    });
  }
}
