import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BindMount } from "./docker.js";
import type { CommandRunner } from "./exec.js";

/** User name of the entry the host adds for a foreign uid. */
const ENTRY_NAME = "orca-host-user";
/** Home directory in the runner image (writable for every uid). */
const HOME_DIR = "/home/runner";

/** The image's passwd file, extended by an entry for `uid:gid`; unchanged if the uid already exists. */
export function withPasswdEntry(base: string, uid: number, gid: number): string {
  const known = base.split("\n").some((line) => line.split(":")[2] === String(uid));
  if (known) {
    return base;
  }
  const text = base.endsWith("\n") || base === "" ? base : `${base}\n`;
  return `${text}${ENTRY_NAME}:x:${String(uid)}:${String(gid)}:orca-host-user:${HOME_DIR}:/bin/sh\n`;
}

/** Splits `uid:gid`; `undefined` if it is not two numbers. */
export function parseUser(user: string): { readonly uid: number; readonly gid: number } | undefined {
  const match = /^(\d+):(\d+)$/.exec(user);
  const uid = match?.[1];
  const gid = match?.[2];
  return uid === undefined || gid === undefined ? undefined : { uid: Number(uid), gid: Number(gid) };
}

/**
 * The runner image does not make `/etc/passwd` writable. If a container runs with the host user's uid, which the image does not
 * know, `ssh` (in the git sidecar) still needs a passwd entry. The host then stores an extended copy of the image's passwd file
 * in its configuration folder and mounts it read-only over `/etc/passwd`. Without `user` (Windows) or with
 * a known uid (1000) nothing is needed.
 */
export class PasswdMounts {
  private base: string | undefined;

  constructor(
    private readonly options: {
      readonly dir: string;
      readonly image: string;
      readonly user: string | undefined;
      readonly run: CommandRunner;
    },
  ) {}

  /** The mount for `/etc/passwd` or `undefined` if the uid is known to the image. */
  async mount(): Promise<BindMount | undefined> {
    const parsed = this.options.user === undefined ? undefined : parseUser(this.options.user);
    if (parsed === undefined) {
      return undefined;
    }
    this.base ??= await this.readBase();
    const content = withPasswdEntry(this.base, parsed.uid, parsed.gid);
    if (content === this.base) {
      return undefined;
    }
    mkdirSync(this.options.dir, { recursive: true, mode: 0o700 });
    const hostPath = join(this.options.dir, `passwd-${String(parsed.uid)}`);
    writeFileSync(hostPath, content, { mode: 0o644 });
    chmodSync(hostPath, 0o644);
    return { hostPath, containerPath: "/etc/passwd", readOnly: true };
  }

  private async readBase(): Promise<string> {
    const result = await this.options.run("docker", ["run", "--rm", "--entrypoint", "cat", this.options.image, "/etc/passwd"], { timeoutMs: 60_000 });
    if (result.exitCode !== 0 || result.stdout === "") {
      throw new Error(`passwd of the runner image not readable: ${result.stderr.trim() || `code ${String(result.exitCode)}`}`);
    }
    return result.stdout;
  }
}
