import { spawn, type ChildProcess } from "node:child_process";
import crossSpawn from "cross-spawn";

export interface Captured {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a program without a shell and collects its output. `cross-spawn` also finds the `.cmd` shims on Windows. */
export function capture(command: string, args: readonly string[], cwd: string): Promise<Captured> {
  return new Promise((resolve) => {
    const child = crossSpawn(command, [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.on("error", (error) => { resolve({ code: 127, stdout, stderr: error.message }); });
    child.on("close", (code) => { resolve({ code: code ?? 1, stdout, stderr }); });
  });
}

/** Ends a process and everything it started. */
export function killTree(pid: number): void {
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" }).on("error", () => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    // Already gone.
  }
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface StreamOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** Written to stdin; prompts go this way so that their length and characters never matter. */
  readonly input: string;
  readonly timeoutMs: number;
  onLine(line: string): void;
  onStart(child: ChildProcess): void;
}

export interface StreamResult {
  readonly code: number;
  readonly timedOut: boolean;
  readonly stderrTail: string;
}

export function stream(options: StreamOptions): Promise<StreamResult> {
  return new Promise((resolve) => {
    // Its own process group, so that the CLI's children end with it.
    const child = crossSpawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let pending = "";
    let stderrTail = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid !== undefined) {
        killTree(child.pid);
      }
    }, options.timeoutMs);
    const finish = (code: number, message?: string): void => {
      clearTimeout(timer);
      if (pending !== "") {
        options.onLine(pending);
        pending = "";
      }
      resolve({ code, timedOut, stderrTail: (message ?? stderrTail).trim() });
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const lines = `${pending}${chunk}`.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        options.onLine(line);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => (stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-4000)));
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(options.input);
    child.on("error", (error) => { finish(127, error.message); });
    child.on("close", (code) => { finish(code ?? 1); });
    options.onStart(child);
  });
}
