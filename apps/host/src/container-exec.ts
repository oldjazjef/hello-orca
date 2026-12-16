import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

/** Result of a command in the container. A non-zero exit code is not an exception. */
export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ExecOptions {
  /** Working directory in the container. */
  readonly cwd?: string;
  /** Additional environment variables for this command only. */
  readonly env?: Readonly<Record<string, string>>;
  /** Live output (pieces of text, not necessarily lines). */
  readonly onStdout?: (text: string) => void;
  readonly onStderr?: (text: string) => void;
  /** Text for standard input (e.g. credentials, so they never appear in an argument list). */
  readonly stdin?: string;
}

/** A running command. `kill` only ends the local client process; the caller stops the process in the container. */
export interface ExecProcess {
  readonly finished: Promise<ExecResult>;
  kill(): void;
}

/**
 * Runs commands in a running runner container. Arguments always come as an array (no shell string); the
 * container user is the container's own (`docker exec` without `--user`).
 */
export interface ContainerExec {
  start(container: string, argv: readonly string[], options?: ExecOptions): ExecProcess;
}

/** Arguments for `docker exec`; pure so that the construction is testable. */
export function dockerExecArgs(
  container: string,
  argv: readonly string[],
  cwd: string | undefined,
  env: Readonly<Record<string, string>> = {},
  interactive = false,
): string[] {
  const envArgs = Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]);
  return ["exec", ...(interactive ? ["--interactive"] : []), ...(cwd === undefined ? [] : ["--workdir", cwd]), ...envArgs, container, ...argv];
}

/**
 * Starts `docker <args>` without a shell and returns output and exit code. With `stdin` standard input is written (docker
 * needs `--interactive` in `args` for that) and closed.
 */
export function spawnDocker(args: readonly string[], options: Pick<ExecOptions, "onStdout" | "onStderr" | "stdin">): ExecProcess {
  const child = spawn("docker", [...args], { stdio: ["pipe", "pipe", "pipe"] });
  // Without `--interactive` docker does not read standard input; it is closed immediately.
  child.stdin.on("error", () => undefined);
  child.stdin.end(options.stdin ?? "");
  const outDecoder = new StringDecoder("utf8");
  const errDecoder = new StringDecoder("utf8");
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    const text = outDecoder.write(chunk);
    stdout += text;
    options.onStdout?.(text);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    const text = errDecoder.write(chunk);
    stderr += text;
    options.onStderr?.(text);
  });
  const finished = new Promise<ExecResult>((resolve, reject) => {
    child.on("error", (error) => {
      reject(error);
    });
    child.on("close", (code, signal) => {
      stdout += outDecoder.end();
      stderr += errDecoder.end();
      // Without an exit code the client was terminated by a signal.
      resolve({ exitCode: code ?? (signal === null ? 1 : 128), stdout, stderr });
    });
  });
  return {
    finished,
    kill: () => {
      child.kill("SIGTERM");
    },
  };
}

/** `ContainerExec` via the `docker` CLI (`spawn` without a shell). */
export class DockerExec implements ContainerExec {
  start(container: string, argv: readonly string[], options: ExecOptions = {}): ExecProcess {
    const interactive = options.stdin !== undefined;
    return spawnDocker(dockerExecArgs(container, argv, options.cwd, options.env, interactive), options);
  }
}
