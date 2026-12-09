import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BindMount } from "./docker.js";
import type { CommandRunner } from "./exec.js";

/** Benutzername des Eintrags, den der Host für eine fremde uid ergänzt. */
const ENTRY_NAME = "orca-host-user";
/** Home-Verzeichnis im Runner-Image (für jede uid beschreibbar). */
const HOME_DIR = "/home/runner";

/** Die passwd-Datei des Images, ergänzt um einen Eintrag für `uid:gid`; unverändert, wenn die uid schon vorkommt. */
export function withPasswdEntry(base: string, uid: number, gid: number): string {
  const known = base.split("\n").some((line) => line.split(":")[2] === String(uid));
  if (known) {
    return base;
  }
  const text = base.endsWith("\n") || base === "" ? base : `${base}\n`;
  return `${text}${ENTRY_NAME}:x:${String(uid)}:${String(gid)}:orca-host-user:${HOME_DIR}:/bin/sh\n`;
}

/** Zerlegt `uid:gid`; `undefined`, wenn es keine zwei Zahlen sind. */
export function parseUser(user: string): { readonly uid: number; readonly gid: number } | undefined {
  const match = /^(\d+):(\d+)$/.exec(user);
  const uid = match?.[1];
  const gid = match?.[2];
  return uid === undefined || gid === undefined ? undefined : { uid: Number(uid), gid: Number(gid) };
}

/**
 * Das Runner-Image macht `/etc/passwd` nicht beschreibbar. Läuft ein Container mit der uid des Host-Benutzers, die das Image nicht
 * kennt, braucht `ssh` (im Git-Sidecar) trotzdem einen passwd-Eintrag. Der Host legt dann eine ergänzte Kopie der passwd-Datei
 * des Images in seinem Konfigurationsordner ab und mountet sie read-only über `/etc/passwd`. Ohne `user` (Windows) oder mit
 * einer bekannten uid (1000) ist nichts nötig.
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

  /** Der Mount für `/etc/passwd` oder `undefined`, wenn die uid dem Image bekannt ist. */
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
      throw new Error(`passwd des Runner-Images nicht lesbar: ${result.stderr.trim() || `Code ${String(result.exitCode)}`}`);
    }
    return result.stdout;
  }
}
