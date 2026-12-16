import { type ExecOptions, type ExecProcess, type ExecResult, spawnDocker } from "./container-exec.js";
import { type BindMount, runnerVolumes, securityOptArgs } from "./docker.js";

// The git sidecar: a short-lived container (`docker run --rm`) with the same image as the runner but the entrypoint
// `orca-git` (images/runner/orca-git.sh). Only it gets the git, SSH and GitHub credentials of the host owner. It shares
// neither the PID namespace nor the file system with the agent's container; the only things shared are the Docker volumes of the
// runner: the mirror (only the sidecar writes), `/project` and `/work` (read-only for the sidecar).

/** Location of the script in the image. */
export const ORCA_GIT_ENTRYPOINT = "/usr/local/bin/orca-git";

/** How long a single sidecar runs at most (cloning large repositories included), then it is terminated. */
export const SIDECAR_TIMEOUT_MS = 30 * 60 * 1000;

/** Runs `orca-git <argv>` in a sidecar. Without `runnerId` no runner volume is attached to the sidecar (`gh` needs none). */
export interface GitSidecar {
  start(runnerId: string | undefined, argv: readonly string[], options?: Pick<ExecOptions, "onStdout" | "onStderr">): ExecProcess;
}

export interface SidecarRunSpec {
  readonly name: string;
  readonly image: string;
  readonly user: string | undefined;
  readonly securityOpts: readonly string[];
  /** Credentials of the host (read-only) and further mounts, e.g. the extended passwd file. */
  readonly mounts: readonly BindMount[];
  /** Volumes of the runner; `undefined` for commands without a repository. */
  readonly runnerId: string | undefined;
  /** The hello-orca GitHub login arrives via standard input; then `true`. */
  readonly stdinGhHosts: boolean;
  readonly argv: readonly string[];
}

/** Arguments for the sidecar's `docker run`; pure so that the construction is testable. */
export function sidecarRunArgs(spec: SidecarRunSpec): string[] {
  const volumes: BindMount[] =
    spec.runnerId === undefined
      ? []
      : [
          { hostPath: runnerVolumes(spec.runnerId).mirror, containerPath: "/orca/mirror", readOnly: false },
          { hostPath: runnerVolumes(spec.runnerId).project, containerPath: "/project", readOnly: true },
          { hostPath: runnerVolumes(spec.runnerId).work, containerPath: "/work", readOnly: true },
        ];
  return [
    "run",
    "--rm",
    "--init",
    ...(spec.stdinGhHosts ? ["--interactive", "--env", "ORCA_GH_HOSTS_STDIN=1"] : []),
    "--name",
    spec.name,
    "--label",
    "orca.git-sidecar=true",
    "--entrypoint",
    ORCA_GIT_ENTRYPOINT,
    "--workdir",
    "/tmp",
    "--cap-drop",
    "ALL",
    ...(spec.user === undefined ? [] : ["--user", spec.user]),
    ...securityOptArgs(spec.securityOpts),
    ...[...spec.mounts, ...volumes].flatMap((mount) => ["--volume", `${mount.hostPath}:${mount.containerPath}${mount.readOnly ? ":ro" : ""}`]),
    spec.image,
    ...spec.argv,
  ];
}

export interface DockerGitSidecarOptions {
  readonly image: string;
  /** `uid:gid` as with the runners; `undefined` on Windows. */
  readonly user: string | undefined;
  readonly securityOpts: readonly string[];
  /** Credential mounts; evaluated on every start. */
  readonly credentials: () => readonly BindMount[];
  /** Further mounts (e.g. passwd for a foreign uid). */
  readonly extraMounts?: () => Promise<readonly BindMount[]>;
  /** `hosts.yml` of the hello-orca GitHub login, if it takes precedence over the login on the machine. */
  readonly ghHosts?: () => string | undefined;
  readonly timeoutMs?: number;
}

/** `GitSidecar` via the `docker` CLI. */
export class DockerGitSidecar implements GitSidecar {
  private counter = 0;

  constructor(private readonly options: DockerGitSidecarOptions) {}

  start(runnerId: string | undefined, argv: readonly string[], options: Pick<ExecOptions, "onStdout" | "onStderr"> = {}): ExecProcess {
    this.counter += 1;
    const name = `orca-git-${String(process.pid)}-${String(Date.now())}-${String(this.counter)}`;
    // The hello-orca GitHub login is also needed for git commands (credential helper), not only for `gh`.
    const hosts = this.options.ghHosts?.();
    const state = { killed: false };
    let child: ExecProcess | undefined;
    const finished = (async (): Promise<ExecResult> => {
      const extra = (await this.options.extraMounts?.()) ?? [];
      if (state.killed) {
        return { exitCode: 143, stdout: "", stderr: "" };
      }
      const args = sidecarRunArgs({
        name,
        image: this.options.image,
        user: this.options.user,
        securityOpts: this.options.securityOpts,
        mounts: [...this.options.credentials(), ...extra],
        runnerId,
        stdinGhHosts: hosts !== undefined,
        argv,
      });
      child = spawnDocker(args, { ...options, ...(hosts === undefined ? {} : { stdin: hosts }) });
      const timer = setTimeout(() => {
        child?.kill();
      }, this.options.timeoutMs ?? SIDECAR_TIMEOUT_MS);
      try {
        return await child.finished;
      } finally {
        clearTimeout(timer);
      }
    })();
    return {
      finished,
      kill: () => {
        state.killed = true;
        child?.kill();
      },
    };
  }
}
