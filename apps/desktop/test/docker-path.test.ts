import { describe, expect, it } from "vitest";
import { dockerSearchPath, macDockerDirs } from "../src/local-server/docker-path.js";

describe("dockerSearchPath", () => {
  it("keeps the PATH unchanged outside macOS", () => {
    expect(dockerSearchPath("/usr/bin:/bin", "linux", "/home/eve")).toBe("/usr/bin:/bin");
    expect(dockerSearchPath("C:\\Windows", "win32", "C:\\Users\\eve")).toBe("C:\\Windows");
    expect(dockerSearchPath(undefined, "linux", "/home/eve")).toBeUndefined();
  });

  it("adds the Docker folders on macOS after the existing entries, without duplicates", () => {
    const result = dockerSearchPath("/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin", "darwin", "/Users/eve");
    const entries = result?.split(":") ?? [];
    expect(entries.slice(0, 5)).toEqual(["/usr/bin", "/bin", "/usr/sbin", "/sbin", "/usr/local/bin"]);
    expect(entries).toContain("/opt/homebrew/bin");
    expect(entries).toContain("/Users/eve/.orbstack/bin");
    expect(entries).toContain("/Users/eve/.rd/bin");
    expect(entries).toContain("/Users/eve/.docker/bin");
    expect(new Set(entries).size).toBe(entries.length);
  });

  it("builds a usable PATH on macOS without any PATH", () => {
    const entries = dockerSearchPath(undefined, "darwin", "/Users/eve")?.split(":") ?? [];
    expect(entries).toEqual([...macDockerDirs("/Users/eve"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"]);
    expect(entries).not.toContain("");
  });
});
