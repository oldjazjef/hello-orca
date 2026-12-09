import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

/** Ergebnis eines Befehls im Container. Ein Exit-Code ungleich 0 ist kein Ausnahmefehler. */
export interface ExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ExecOptions {
  /** Arbeitsverzeichnis im Container. */
  readonly cwd?: string;
  /** Zusätzliche Umgebungsvariablen nur für diesen Befehl. */
  readonly env?: Readonly<Record<string, string>>;
  /** Live-Ausgabe (Textstücke, nicht unbedingt Zeilen). */
  readonly onStdout?: (text: string) => void;
  readonly onStderr?: (text: string) => void;
  /** Text für die Standardeingabe (z. B. Zugangsdaten, damit sie nie in einer Argumentliste stehen). */
  readonly stdin?: string;
}

/** Ein laufender Befehl. `kill` beendet nur den lokalen Client-Prozess; den Prozess im Container stoppt der Aufrufer. */
export interface ExecProcess {
  readonly finished: Promise<ExecResult>;
  kill(): void;
}

/**
 * Führt Befehle in einem laufenden Runner-Container aus. Argumente kommen immer als Array (kein Shell-String); der
 * Container-Benutzer ist der des Containers (`docker exec` ohne `--user`).
 */
export interface ContainerExec {
  start(container: string, argv: readonly string[], options?: ExecOptions): ExecProcess;
}

/** Argumente für `docker exec`; rein, damit der Aufbau testbar ist. */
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
 * Startet `docker <args>` ohne Shell und liefert Ausgabe und Exit-Code. Mit `stdin` wird die Standardeingabe (docker
 * braucht dafür `--interactive` in `args`) geschrieben und geschlossen.
 */
export function spawnDocker(args: readonly string[], options: Pick<ExecOptions, "onStdout" | "onStderr" | "stdin">): ExecProcess {
  const child = spawn("docker", [...args], { stdio: ["pipe", "pipe", "pipe"] });
  // Ohne `--interactive` liest docker die Standardeingabe nicht; sie wird gleich geschlossen.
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
      // Ohne Exit-Code wurde der Client durch ein Signal beendet.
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

/** `ContainerExec` über das `docker`-CLI (`spawn` ohne Shell). */
export class DockerExec implements ContainerExec {
  start(container: string, argv: readonly string[], options: ExecOptions = {}): ExecProcess {
    const interactive = options.stdin !== undefined;
    return spawnDocker(dockerExecArgs(container, argv, options.cwd, options.env, interactive), options);
  }
}
