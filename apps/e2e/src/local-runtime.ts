import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod";
import type {
  ContainerExec,
  ExecOptions,
  ExecProcess,
  ExecResult,
} from "../../host/src/container-exec.js";
import type {
  ContainerInfo,
  ContainerSpec,
  DockerAdapter,
  DockerCheck,
} from "../../host/src/docker.js";
import {
  LABEL_EGRESS,
  LABEL_LAYOUT,
  LABEL_PROJECT_ID,
  LABEL_REPOSITORIES,
  LABEL_RUNNER_ID,
  runnerVolumes,
} from "../../host/src/docker.js";
import type { GitSidecar } from "../../host/src/git-sidecar.js";
import { claudeProjectDirName } from "../../host/src/harness-plan.js";
import { ORCA_MCP_ENTRY } from "../../host/src/job-plan.js";
import { FakeGitHub, GITHUB } from "./fake-github.js";

// The host's real job and change set code runs unchanged; only the three seams to Docker are replaced so that the
// tests run where Docker images cannot be built (and in a few seconds instead of minutes):
// - `LocalDocker` "starts" a runner by doing what the runner's entrypoint does (clone the repositories from the mirror)
//   in folders that stand in for the runner's volumes and mounts.
// - `LocalExec` runs the commands the host would `docker exec` in the runner as local processes, with every container
//   path (/project, /work, /orca/…, /home/runner) mapped to its folder. Real git, real Claude Code / Codex, real runner MCP.
// - `LocalGitSidecar` runs the real sidecar script (images/runner/orca-git.sh) with its folders pointed at the runner's
//   volumes, and answers `gh` from the fake GitHub. `https://github.com/…` URLs go to the local git server.

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
export const ORCA_GIT_SCRIPT = join(REPO_ROOT, "images/runner/orca-git.sh");
const RUNNER_MCP_DIR = join(REPO_ROOT, "apps/runner-mcp");
/** Where the runner image has the runner MCP server (`/opt/orca/runner-mcp/dist/index.js` → `/opt/orca/runner-mcp`). */
const CONTAINER_RUNNER_MCP_DIR = ORCA_MCP_ENTRY.replace(
  /\/dist\/index\.js$/,
  "",
);

const Repositories = z.array(
  z.object({
    alias: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    defaultBranch: z.string().min(1),
  }),
);

/** A container path and the local folder that stands in for it. */
interface PathMapping {
  readonly container: string;
  readonly local: string;
}

interface LocalContainer {
  readonly info: ContainerInfo;
  readonly mappings: readonly PathMapping[];
  readonly env: Readonly<Record<string, string>>;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replaces container paths in a text (argument, environment value, MCP configuration) with their local folders. */
export function mapPaths(
  text: string,
  mappings: readonly PathMapping[],
): string {
  // One pass over the text with all container paths at once (longest first): a local folder that itself contains a
  // container path (CI checks out under /home/runner/…) must never be mapped a second time.
  const alternatives = mappings.map((mapping) => {
    // Only whole path segments: `/work` but not `/workspace`, and not inside a longer path.
    // A container path ending in "-" is a file name prefix (`/tmp/orca-`): no boundary after it.
    const boundary = mapping.container.endsWith("-")
      ? ""
      : `(?=$|[/"'\\s:,;}\\]])`;
    return `${escapeRegExp(mapping.container)}${boundary}`;
  });
  const pattern = new RegExp(`(?<![\\w.~-])(?:${alternatives.join("|")})`, "g");
  const local = new Map(
    mappings.map((mapping) => [mapping.container, mapping.local]),
  );
  const result = text.replace(pattern, (match) => local.get(match) ?? match);
  // Claude keeps a session under ~/.claude/projects/<working folder with every non-alphanumeric character as "-">.
  for (const mapping of mappings) {
    const encoded = claudeProjectDirName(mapping.container);
    if (result.startsWith(encoded)) {
      return claudeProjectDirName(mapping.local) + result.slice(encoded.length);
    }
  }
  return result;
}

/** Runs a local process with live output; `kill` ends it. */
function spawnLocal(
  command: string,
  args: readonly string[],
  options: ExecOptions & { readonly env: Readonly<Record<string, string>> },
): ExecProcess {
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: { ...options.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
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
  const finished = new Promise<ExecResult>((resolvePromise) => {
    child.on("error", (error) => {
      // Like `docker exec` with a missing program: exit code 127 and a message, no exception.
      resolvePromise({
        exitCode: 127,
        stdout,
        stderr: `${stderr}${error.message}\n`,
      });
    });
    child.on("close", (code, signal) => {
      stdout += outDecoder.end();
      stderr += errDecoder.end();
      resolvePromise({
        exitCode: code ?? (signal === null ? 1 : 128),
        stdout,
        stderr,
      });
    });
  });
  return {
    finished,
    kill: () => {
      child.kill("SIGTERM");
    },
  };
}

/**
 * The commands of a test that still run. When a test ends the host may still fetch a mirror or run an agent; such a command
 * would write its folders again while the cleanup deletes them (ENOTEMPTY), so the cleanup closes this first.
 */
class RunningCommands {
  private closed = false;
  private readonly running = new Set<ExecProcess>();

  /** Starts a command, or refuses it once the test is over. */
  run(start: () => ExecProcess): ExecProcess {
    if (this.closed) {
      return {
        finished: Promise.resolve({
          exitCode: 1,
          stdout: "",
          stderr: "The test is over: no new commands.\n",
        }),
        kill: () => undefined,
      };
    }
    const command = start();
    this.running.add(command);
    const done = (): void => {
      this.running.delete(command);
    };
    command.finished.then(done, done);
    return command;
  }

  /** Refuses new commands, ends the running ones and waits until they are gone. */
  async close(): Promise<void> {
    this.closed = true;
    const running = [...this.running];
    for (const command of running) {
      command.kill();
    }
    await Promise.allSettled(running.map((command) => command.finished));
  }
}

/** Claude Code and Codex in the runner image's versions, if `scripts/install-clis.sh` installed them; they come first in the PATH. */
export const CLI_BIN = join(REPO_ROOT, "apps/e2e/.clis/node_modules/.bin");

/** Environment every local process starts with: the test machine's PATH and locale, nothing else of the test's environment. */
function baseEnv(): Record<string, string> {
  const path = process.env["PATH"] ?? "/usr/local/bin:/usr/bin:/bin";
  const env: Record<string, string> = {
    PATH: existsSync(CLI_BIN) ? `${CLI_BIN}:${path}` : path,
    LANG: "C.UTF-8",
  };
  for (const key of [
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
  ]) {
    const value = process.env[key];
    if (value !== undefined) {
      env[key] = value;
    }
  }
  return env;
}

export interface LocalDockerOptions {
  /** Folder for volumes, runner homes and temporary files. */
  readonly root: string;
}

/** `DockerAdapter` without Docker: a runner is a set of folders; starting it clones the repositories like the entrypoint. */
export class LocalDocker implements DockerAdapter {
  private readonly containers = new Map<string, LocalContainer>();
  /** Runners whose start should fail (to test the host's error path). */
  readonly failingStarts = new Set<string>();

  constructor(private readonly options: LocalDockerOptions) {}

  volumePath(name: string): string {
    return join(this.options.root, "volumes", name);
  }

  runnerRoot(runnerId: string): string {
    return join(this.options.root, "runners", runnerId);
  }

  container(name: string): LocalContainer | undefined {
    return this.containers.get(name);
  }

  check(): Promise<DockerCheck> {
    return Promise.resolve({ ok: true, version: "local" });
  }

  imageExists(): Promise<boolean> {
    return Promise.resolve(true);
  }

  async start(spec: ContainerSpec): Promise<void> {
    const runnerId = spec.labels[LABEL_RUNNER_ID] ?? spec.name;
    if (this.failingStarts.has(runnerId)) {
      throw new Error("The container could not be started (simulated).");
    }
    const root = this.runnerRoot(runnerId);
    const mappings: PathMapping[] = [
      ...spec.mounts.map((mount) => ({
        container: mount.containerPath,
        local: mount.hostPath.startsWith("/")
          ? mount.hostPath
          : this.volumePath(mount.hostPath),
      })),
      { container: "/home/runner", local: join(root, "home") },
      { container: "/tmp/orca-", local: join(root, "tmp", "orca-") },
      { container: CONTAINER_RUNNER_MCP_DIR, local: RUNNER_MCP_DIR },
    ].sort((a, b) => b.container.length - a.container.length);
    for (const mapping of mappings) {
      if (mapping.local.startsWith(this.options.root)) {
        mkdirSync(
          mapping.container === "/tmp/orca-"
            ? join(root, "tmp")
            : mapping.local,
          { recursive: true },
        );
      }
    }
    const env = Object.fromEntries(
      Object.entries(spec.env).map(([key, value]) => [
        key,
        mapPaths(value, mappings),
      ]),
    );
    // The entrypoint's step 2: clone every repository from the mirror into /project.
    const mirror = mappings.find(
      (mapping) => mapping.container === "/orca/mirror",
    )?.local;
    const project = mappings.find(
      (mapping) => mapping.container === "/project",
    )?.local;
    if (mirror === undefined || project === undefined) {
      throw new Error("The runner has no mirror or project volume.");
    }
    for (const repository of Repositories.parse(
      JSON.parse(spec.env["ORCA_REPOSITORIES"] ?? "[]"),
    )) {
      if (existsSync(join(project, repository.alias, ".git"))) {
        continue;
      }
      const clone = await spawnLocal(
        "git",
        [
          "clone",
          "--quiet",
          "--no-hardlinks",
          "--branch",
          repository.defaultBranch,
          "--",
          join(mirror, `${repository.alias}.git`),
          join(project, repository.alias),
        ],
        {
          env: {
            ...baseEnv(),
            ...env,
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
          },
        },
      ).finished;
      if (clone.exitCode !== 0) {
        throw new Error(
          `Clone of "${repository.alias}" from the mirror failed: ${clone.stderr}`,
        );
      }
    }
    this.containers.set(spec.name, {
      info: {
        name: spec.name,
        runnerId,
        status: "running",
        health: "healthy",
        exitCode: 0,
        layout: spec.labels[LABEL_LAYOUT],
        egress: spec.labels[LABEL_EGRESS],
        projectId: spec.labels[LABEL_PROJECT_ID],
        repositories: spec.labels[LABEL_REPOSITORIES],
      },
      mappings,
      env,
    });
  }

  updateLimits(): Promise<void> {
    return Promise.resolve();
  }

  inspect(name: string): Promise<ContainerInfo | undefined> {
    return Promise.resolve(this.containers.get(name)?.info);
  }

  listManaged(): Promise<readonly ContainerInfo[]> {
    return Promise.resolve(
      [...this.containers.values()].map((container) => container.info),
    );
  }

  stopAndRemove(name: string): Promise<void> {
    const container = this.containers.get(name);
    this.containers.delete(name);
    if (container !== undefined) {
      rmSync(this.runnerRoot(container.info.runnerId), {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
    return Promise.resolve();
  }

  removeVolumes(names: readonly string[]): Promise<void> {
    for (const name of names) {
      rmSync(this.volumePath(name), {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
    return Promise.resolve();
  }

  logsTail(): Promise<string> {
    return Promise.resolve("");
  }

  logsSince(): Promise<string> {
    return Promise.resolve("");
  }

  daemonTime(): Promise<Date | undefined> {
    return Promise.resolve(new Date());
  }

  startEgress(): Promise<void> {
    return Promise.resolve();
  }

  removeEgress(): Promise<void> {
    return Promise.resolve();
  }

  listEgressRunnerIds(): Promise<readonly string[]> {
    return Promise.resolve([]);
  }
}

/** A command the host ran "in the container", for assertions. */
export interface LocalExecCall {
  readonly container: string;
  readonly argv: readonly string[];
}

/** `ContainerExec` that runs the commands locally with the container's paths mapped to its folders. */
export class LocalExec implements ContainerExec {
  readonly calls: LocalExecCall[] = [];
  private readonly commands = new RunningCommands();

  constructor(private readonly docker: LocalDocker) {}

  /** Ends the commands that still run; no new ones start. */
  close(): Promise<void> {
    return this.commands.close();
  }

  start(
    container: string,
    argv: readonly string[],
    options: ExecOptions = {},
  ): ExecProcess {
    this.calls.push({ container, argv: [...argv] });
    const local = this.docker.container(container);
    const [command, ...rest] = argv;
    if (local === undefined || command === undefined) {
      return {
        finished: Promise.resolve({
          exitCode: 1,
          stdout: "",
          stderr: `Error response from daemon: No such container: ${container}\n`,
        }),
        kill: () => undefined,
      };
    }
    const args = rest.map((arg) => mapPaths(arg, local.mappings));
    // The MCP configuration that the host writes for the runner names container paths (socket, runner MCP): a local copy maps them.
    const configIndex = args.indexOf("--mcp-config");
    const configPath = configIndex === -1 ? undefined : args[configIndex + 1];
    if (
      configPath !== undefined &&
      configPath.endsWith(".json") &&
      existsSync(configPath)
    ) {
      const localConfig = configPath.replace(/\.json$/, ".local.json");
      writeFileSync(
        localConfig,
        mapPaths(readFileSync(configPath, "utf8"), local.mappings),
      );
      args[configIndex + 1] = localConfig;
    }
    // The runner runs as the host user's uid, never root. Where the tests run as root (some CI sandboxes) Claude Code would
    // refuse `--dangerously-skip-permissions`; IS_SANDBOX tells it that this is an isolated environment, like the runner.
    const sandbox = process.getuid?.() === 0 ? { IS_SANDBOX: "1" } : {};
    const env = {
      ...baseEnv(),
      ...sandbox,
      ...local.env,
      ...Object.fromEntries(
        Object.entries(options.env ?? {}).map(([key, value]) => [
          key,
          mapPaths(value, local.mappings),
        ]),
      ),
    };
    return this.commands.run(() =>
      spawnLocal(command, args, {
        ...options,
        ...(options.cwd === undefined
          ? {}
          : { cwd: mapPaths(options.cwd, local.mappings) }),
        env,
      }),
    );
  }
}

/** `GitSidecar` with the real `orca-git` script and the fake GitHub for `gh`. */
export class LocalGitSidecar implements GitSidecar {
  /** Every sidecar command, for assertions. */
  readonly calls: string[][] = [];
  private readonly commands = new RunningCommands();
  private counter = 0;

  constructor(
    private readonly docker: LocalDocker,
    private readonly github: FakeGitHub,
    private readonly root: string,
  ) {}

  /** Ends the commands that still run; no new ones start. */
  close(): Promise<void> {
    return this.commands.close();
  }

  start(
    runnerId: string | undefined,
    argv: readonly string[],
    options: Pick<ExecOptions, "onStdout" | "onStderr"> = {},
  ): ExecProcess {
    return this.commands.run(() => this.startCommand(runnerId, argv, options));
  }

  private startCommand(
    runnerId: string | undefined,
    argv: readonly string[],
    options: Pick<ExecOptions, "onStdout" | "onStderr">,
  ): ExecProcess {
    this.calls.push([...argv]);
    if (argv[0] === "gh") {
      const result = this.github.gh(argv.slice(1));
      options.onStdout?.(result.stdout);
      options.onStderr?.(result.stderr);
      return { finished: Promise.resolve(result), kill: () => undefined };
    }
    this.counter += 1;
    const home = join(this.root, "sidecar", String(this.counter));
    mkdirSync(home, { recursive: true });
    const volumes =
      runnerId === undefined ? undefined : runnerVolumes(runnerId);
    const env: Record<string, string> = {
      ...baseEnv(),
      ORCA_GIT_HOME: home,
      ORCA_GIT_LOGIN_DIR: join(this.root, "host-login"),
      ...(volumes === undefined
        ? {}
        : {
            ORCA_GIT_MIRROR_DIR: this.docker.volumePath(volumes.mirror),
            ORCA_GIT_WORK_DIR: this.docker.volumePath(volumes.work),
            ORCA_GIT_PROJECT_DIR: this.docker.volumePath(volumes.project),
          }),
      // Trust the local git server's certificate (a real sidecar trusts github.com's).
      GIT_SSL_CAINFO: this.github.caFile,
    };
    if (volumes !== undefined) {
      mkdirSync(this.docker.volumePath(volumes.mirror), { recursive: true });
    }
    const args = argv.map((arg) =>
      arg.startsWith(GITHUB) ? this.github.localUrl(arg) : arg,
    );
    const process = spawnLocal("sh", [ORCA_GIT_SCRIPT, ...args], {
      ...options,
      cwd: home,
      env,
    });
    return {
      finished: process.finished.finally(() => {
        rmSync(home, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 200,
        });
      }),
      kill: () => {
        process.kill();
      },
    };
  }
}
