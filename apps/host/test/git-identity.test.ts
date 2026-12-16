import { describe, expect, it } from "vitest";
import type { CommandResult } from "../src/exec.js";
import { FALLBACK_IDENTITY, identityEnv, readHostIdentity } from "../src/git-identity.js";

function runner(values: Record<string, string | undefined>) {
  const calls: string[][] = [];
  const run = (command: string, args: readonly string[]): Promise<CommandResult> => {
    calls.push([command, ...args]);
    const value = values[args.at(-1) ?? ""];
    return Promise.resolve(value === undefined ? { stdout: "", stderr: "", exitCode: 1 } : { stdout: `${value}\n`, stderr: "", exitCode: 0 });
  };
  return { calls, run };
}

describe("Commit identity of the host", () => {
  it("reads user.name and user.email from the global git configuration", async () => {
    const { calls, run } = runner({ "user.name": "Ada Lovelace", "user.email": "ada@example.com" });
    expect(await readHostIdentity(run)).toEqual({ name: "Ada Lovelace", email: "ada@example.com" });
    expect(calls).toContainEqual(["git", "config", "--global", "--get", "user.name"]);
  });

  it("uses the neutral identity for missing values", async () => {
    expect(await readHostIdentity(runner({}).run)).toEqual(FALLBACK_IDENTITY);
    expect(await readHostIdentity(runner({ "user.name": "Ada" }).run)).toEqual({ name: "Ada", email: FALLBACK_IDENTITY.email });
  });

  it("tolerates missing git", async () => {
    expect(await readHostIdentity(() => Promise.reject(new Error("git missing")))).toEqual(FALLBACK_IDENTITY);
  });

  it("removes control characters and shortens values", async () => {
    const { run } = runner({ "user.name": `Ada\nGIT_X=1${"x".repeat(300)}`, "user.email": "a@b.c" });
    const identity = await readHostIdentity(run);
    expect(identity.name).not.toContain("\n");
    expect(identity.name.length).toBe(200);
  });

  it("delivers the four environment variables of git", () => {
    expect(identityEnv({ name: "A", email: "a@b.c" })).toEqual({ GIT_AUTHOR_NAME: "A", GIT_AUTHOR_EMAIL: "a@b.c", GIT_COMMITTER_NAME: "A", GIT_COMMITTER_EMAIL: "a@b.c" });
  });
});
