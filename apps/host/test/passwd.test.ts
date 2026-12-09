import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandResult } from "../src/exec.js";
import { parseUser, PasswdMounts, withPasswdEntry } from "../src/passwd.js";

const BASE = "root:x:0:0:root:/root:/bin/bash\nrunner:x:1000:1000::/home/runner:/bin/bash\n";

describe("passwd für fremde uids", () => {
  it("ergänzt einen Eintrag nur, wenn die uid fehlt", () => {
    expect(withPasswdEntry(BASE, 1000, 1000)).toBe(BASE);
    expect(withPasswdEntry(BASE, 501, 20)).toBe(`${BASE}orca-host-user:x:501:20:orca-host-user:/home/runner:/bin/sh\n`);
    expect(withPasswdEntry("", 501, 20)).toBe("orca-host-user:x:501:20:orca-host-user:/home/runner:/bin/sh\n");
  });

  it("zerlegt uid:gid strikt", () => {
    expect(parseUser("501:20")).toEqual({ uid: 501, gid: 20 });
    expect(parseUser("node")).toBeUndefined();
    expect(parseUser("1000")).toBeUndefined();
  });

  it("legt für eine fremde uid eine Datei an und mountet sie read-only über /etc/passwd", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-passwd-"));
    const calls: string[][] = [];
    const run = (command: string, args: readonly string[]): Promise<CommandResult> => {
      calls.push([command, ...args]);
      return Promise.resolve({ stdout: BASE, stderr: "", exitCode: 0 });
    };
    const passwd = new PasswdMounts({ dir, image: "orca-runner", user: "501:20", run });
    const mount = await passwd.mount();
    expect(mount).toEqual({ hostPath: join(dir, "passwd-501"), containerPath: "/etc/passwd", readOnly: true });
    expect(readFileSync(join(dir, "passwd-501"), "utf8")).toContain("orca-host-user:x:501:20");
    expect(statSync(join(dir, "passwd-501")).mode & 0o777).toBe(0o644);
    await passwd.mount();
    expect(calls).toHaveLength(1); // das Image wird nur einmal gelesen
    expect(calls[0]).toEqual(["docker", "run", "--rm", "--entrypoint", "cat", "orca-runner", "/etc/passwd"]);
  });

  it("braucht keinen Mount für die uid des Images und keinen unter Windows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-passwd-"));
    const run = (): Promise<CommandResult> => Promise.resolve({ stdout: BASE, stderr: "", exitCode: 0 });
    expect(await new PasswdMounts({ dir, image: "i", user: "1000:1000", run }).mount()).toBeUndefined();
    expect(await new PasswdMounts({ dir, image: "i", user: undefined, run }).mount()).toBeUndefined();
  });
});
