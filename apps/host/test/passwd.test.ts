import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CommandResult } from "../src/exec.js";
import { parseUser, PasswdMounts, withPasswdEntry } from "../src/passwd.js";

const BASE = "root:x:0:0:root:/root:/bin/bash\nrunner:x:1000:1000::/home/runner:/bin/bash\n";

describe("passwd for foreign uids", () => {
  it("adds an entry only if the uid is missing", () => {
    expect(withPasswdEntry(BASE, 1000, 1000)).toBe(BASE);
    expect(withPasswdEntry(BASE, 501, 20)).toBe(`${BASE}orca-host-user:x:501:20:orca-host-user:/home/runner:/bin/sh\n`);
    expect(withPasswdEntry("", 501, 20)).toBe("orca-host-user:x:501:20:orca-host-user:/home/runner:/bin/sh\n");
  });

  it("splits uid:gid strictly", () => {
    expect(parseUser("501:20")).toEqual({ uid: 501, gid: 20 });
    expect(parseUser("node")).toBeUndefined();
    expect(parseUser("1000")).toBeUndefined();
  });

  it("creates a file for a foreign uid and mounts it read-only over /etc/passwd", async () => {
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
    expect(calls).toHaveLength(1); // the image is read only once
    expect(calls[0]).toEqual(["docker", "run", "--rm", "--entrypoint", "cat", "orca-runner", "/etc/passwd"]);
  });

  it("needs no mount for the image's uid and none on Windows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-passwd-"));
    const run = (): Promise<CommandResult> => Promise.resolve({ stdout: BASE, stderr: "", exitCode: 0 });
    expect(await new PasswdMounts({ dir, image: "i", user: "1000:1000", run }).mount()).toBeUndefined();
    expect(await new PasswdMounts({ dir, image: "i", user: undefined, run }).mount()).toBeUndefined();
  });
});
