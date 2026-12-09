import { type ExecOptions, type ExecProcess, type ExecResult, spawnDocker } from "./container-exec.js";
import { type BindMount, runnerVolumes, securityOptArgs } from "./docker.js";

// Der Git-Sidecar: ein kurzlebiger Container (`docker run --rm`) mit demselben Image wie der Runner, aber dem Entrypoint
// `orca-git` (images/runner/orca-git.sh). Nur er bekommt die Git-, SSH- und GitHub-Zugangsdaten des Host-Besitzers. Er teilt
// weder den PID-Namensraum noch das Dateisystem mit dem Container des Agents; gemeinsam sind nur die Docker-Volumes des
// Runners: der Mirror (nur der Sidecar schreibt), `/project` und `/work` (für den Sidecar nur lesend).

/** Ort des Skripts im Image. */
export const ORCA_GIT_ENTRYPOINT = "/usr/local/bin/orca-git";

/** Wie lange ein einzelner Sidecar höchstens läuft (Klonen grosser Repositories eingerechnet), dann wird er beendet. */
export const SIDECAR_TIMEOUT_MS = 30 * 60 * 1000;

/** Führt `orca-git <argv>` in einem Sidecar aus. Ohne `runnerId` hängt kein Volume des Runners im Sidecar (`gh` braucht keines). */
export interface GitSidecar {
  start(runnerId: string | undefined, argv: readonly string[], options?: Pick<ExecOptions, "onStdout" | "onStderr">): ExecProcess;
}

export interface SidecarRunSpec {
  readonly name: string;
  readonly image: string;
  readonly user: string | undefined;
  readonly securityOpts: readonly string[];
  /** Zugangsdaten des Hosts (read-only) und weitere Mounts, z. B. die ergänzte passwd-Datei. */
  readonly mounts: readonly BindMount[];
  /** Volumes des Runners; `undefined` für Befehle ohne Repository. */
  readonly runnerId: string | undefined;
  /** Der hello-orca-GitHub-Login kommt per Standardeingabe; dann `true`. */
  readonly stdinGhHosts: boolean;
  readonly argv: readonly string[];
}

/** Argumente für `docker run` des Sidecars; rein, damit der Aufbau testbar ist. */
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
  /** `uid:gid` wie bei den Runnern; `undefined` unter Windows. */
  readonly user: string | undefined;
  readonly securityOpts: readonly string[];
  /** Zugangsdaten-Mounts; wird bei jedem Start ausgewertet. */
  readonly credentials: () => readonly BindMount[];
  /** Weitere Mounts (z. B. passwd für eine fremde uid). */
  readonly extraMounts?: () => Promise<readonly BindMount[]>;
  /** `hosts.yml` des hello-orca-GitHub-Logins, falls er Vorrang vor dem Login auf dem Rechner hat. */
  readonly ghHosts?: () => string | undefined;
  readonly timeoutMs?: number;
}

/** `GitSidecar` über das `docker`-CLI. */
export class DockerGitSidecar implements GitSidecar {
  private counter = 0;

  constructor(private readonly options: DockerGitSidecarOptions) {}

  start(runnerId: string | undefined, argv: readonly string[], options: Pick<ExecOptions, "onStdout" | "onStderr"> = {}): ExecProcess {
    this.counter += 1;
    const name = `orca-git-${String(process.pid)}-${String(Date.now())}-${String(this.counter)}`;
    // Der hello-orca-GitHub-Login wird auch für git-Befehle gebraucht (Credential-Helper), nicht nur für `gh`.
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
