import { execFile, execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

// The built CLI against real git and fake `claude`/`codex` programs.

const ENTRY = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const FAKE = fileURLToPath(new URL("fake-cli.mjs", import.meta.url));

const Call = z.object({ name: z.string(), args: z.array(z.string()), prompt: z.string(), cwd: z.string(), depth: z.string() });
const Tasks = z.object({ tasks: z.array(z.looseObject({ id: z.number(), pid: z.number().optional(), status: z.string(), result: z.string().optional(), error: z.string().optional() })) });

let base: string;
let repo: string;
let env: NodeJS.ProcessEnv;

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function cli(args: string[], extra: NodeJS.ProcessEnv = {}): Promise<Run> {
  return new Promise((resolve) => {
    execFile(process.execPath, [ENTRY, ...args], { cwd: repo, env: { ...env, ...extra } }, (error, stdout, stderr) => {
      resolve({ code: typeof error?.code === "number" ? error.code : error === null ? 0 : 1, stdout, stderr });
    });
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits until a process has ended; on Windows it also keeps its working directory locked until then. */
async function ended(pid: number): Promise<void> {
  await expect.poll(() => alive(pid), { timeout: 20_000 }).toBe(false);
}

async function tasks(args: string[]): Promise<{ code: number; tasks: z.infer<typeof Tasks>["tasks"] }> {
  const run = await cli([...args, "--json"]);
  return { code: run.code, tasks: Tasks.parse(JSON.parse(run.stdout)).tasks };
}

const git = (...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
const calls = (): z.infer<typeof Call>[] =>
  readFileSync(join(base, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => Call.parse(JSON.parse(line)));

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "hello-orca-cli-"));
  repo = join(base, "repo");
  const bin = join(base, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  // Both programs are the same script; it tells them apart by the name it was started as.
  mkdirSync(join(bin, "as"));
  writeFileSync(join(bin, "as", "package.json"), '{"type":"module"}');
  for (const name of ["claude", "codex"]) {
    copyFileSync(FAKE, join(bin, "as", name));
    // What npm puts on the PATH: a shell script, on Windows a .cmd file.
    if (process.platform === "win32") {
      writeFileSync(join(bin, `${name}.cmd`), `@"${process.execPath}" "${join(bin, "as", name)}" %*\r\n`);
    } else {
      writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "as", name)}" "$@"\n`);
      chmodSync(join(bin, name), 0o755);
    }
  }
  // Windows spells the variable "Path"; only one spelling may remain.
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  env = { ...inherited, PATH: `${bin}${delimiter}${process.env["PATH"] ?? ""}`, FAKE_CALLS: join(base, "calls.jsonl"), HELLO_ORCA_CONFIG_DIR: join(base, "config"), HELLO_ORCA_DEPTH: "0" };
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("commit", "--allow-empty", "-m", "start");
  expect((await cli(["init"])).code).toBe(0);
});

afterEach(() => {
  // A background process may still hold a file for a moment on Windows.
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("hello-orca", () => {
  it("assembles a team and keeps its state out of git", async () => {
    const team = z.object({ members: z.array(z.object({ name: z.string(), cli: z.string() })) }).parse(JSON.parse((await cli(["team", "--json"])).stdout));
    expect(team.members.map((member) => `${member.name}:${member.cli}`)).toEqual(["architect:claude", "coder:claude", "reviewer:codex", "scout:claude"]);
    expect(git("status", "--porcelain").trim()).toBe("?? hello-orca.team.json");
    expect((await cli(["init"])).code).toBe(2);
  });

  it("works in an own branch, builds a review on it, continues the session and merges", async () => {
    const first = await tasks(["delegate", "coder", "WRITE a.txt"]);
    expect(first).toMatchObject({ code: 0, tasks: [{ id: 1, status: "done", result: "claude done" }] });
    expect(existsSync(join(repo, "a.txt"))).toBe(false);
    expect((await cli(["diff", "1"])).stdout).toContain("a.txt");

    expect((await tasks(["delegate", "reviewer", "Look at it", "--after", "1"])).code).toBe(0);
    const review = calls().at(-1);
    expect(review?.name).toBe("codex");
    expect(review?.args).toContain("read-only");
    expect(review?.prompt).toContain("claude done");
    expect(review?.depth).toBe("1");
    expect(existsSync(join(review?.cwd ?? "", "a.txt"))).toBe(true);

    expect((await cli(["clean"])).code).toBe(0);
    expect((await tasks(["reply", "1", "WRITE b.txt"])).code).toBe(0);
    expect(calls().at(-1)?.args).toContain("session-claude");
    expect((await cli(["merge", "1"])).code).toBe(0);
    expect(existsSync(join(repo, "a.txt")) && existsSync(join(repo, "b.txt"))).toBe(true);
  });

  it("takes a task of several lines from a file", async () => {
    writeFileSync(join(base, "task.md"), 'first line\nsecond "quoted" %PATH%\n');
    expect((await tasks(["delegate", "scout", "--file", join(base, "task.md")])).code).toBe(0);
    expect(calls().at(-1)?.prompt).toContain('first line\nsecond "quoted" %PATH%');
    expect((await cli(["delegate", "scout", "also", "--file", join(base, "task.md")])).code).toBe(2);
  });

  it("plans a goal with an added specialist and runs it in dependency order", async () => {
    expect((await cli(["plan", "two files", "--out", "plan.json"])).code).toBe(0);
    const run = await tasks(["run", "plan.json"]);
    expect(run.tasks.map((task) => task.status)).toEqual(["done", "done"]);
    expect(git("show", "--stat", "hello-orca/task-2")).toContain("planned.txt");
  });

  it("runs in the background, waits and cancels", async () => {
    expect((await cli(["delegate", "scout", "SLEEP", "--background"])).code).toBe(0);
    expect((await cli(["wait", "1", "--timeout", "1"])).code).toBe(3);
    expect((await cli(["cancel", "1"])).code).toBe(0);
    const cancelled = await tasks(["wait", "1"]);
    expect(cancelled).toMatchObject({ code: 1, tasks: [{ status: "cancelled" }] });
    // Cancelling really ends the agent, and then the process that ran it.
    await ended(Number(readFileSync(join(base, "calls.jsonl.sleeper"), "utf8")));
    await ended(cancelled.tasks[0]?.pid ?? 0);
    expect((await cli(["delegate", "scout", "quick", "--background"])).code).toBe(0);
    const quick = await tasks(["wait", "2"]);
    expect(quick).toMatchObject({ code: 0, tasks: [{ status: "done" }] });
    await ended(quick.tasks[0]?.pid ?? 0);
  });

  it("fails what depends on a failed task and refuses delegation by a delegated agent", async () => {
    expect((await tasks(["delegate", "coder", "FAIL"])).tasks).toMatchObject([{ status: "failed", error: "boom" }]);
    const next = await tasks(["delegate", "coder", "more", "--after", "1"]);
    expect(next).toMatchObject({ code: 1, tasks: [{ status: "failed" }] });
    expect((await cli(["delegate", "coder", "x"], { HELLO_ORCA_DEPTH: "1" })).code).toBe(2);
  });

  it("signs in to a server and starts a job for a handle", async () => {
    const posted: string[] = [];
    const id = "11111111-1111-4111-8111-111111111111";
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString()));
      request.on("end", () => {
        const url = request.url ?? "";
        const signedIn = request.headers.cookie === "orca_session=secret";
        const reply = (status: number, value: unknown): void => {
          response.writeHead(status, { "content-type": "application/json", ...(url === "/api/auth/login" ? { "set-cookie": "orca_session=secret; Path=/; HttpOnly" } : {}) });
          response.end(JSON.stringify(value));
        };
        if (url !== "/api/auth/login" && !signedIn) reply(401, { message: "Not signed in." });
        else if (url === "/api/auth/login") reply(200, {});
        else if (url === "/api/workspaces") reply(200, { workspaces: [{ id, name: "Studio", role: "owner" }] });
        else if (url === `/api/workspaces/${id}/projects`) reply(200, { projects: [{ id, workspaceId: id, name: "App", description: "", createdAt: "2026-01-01T00:00:00.000Z", archivedAt: null, remoteWorkAllowed: true }] });
        else if (url.endsWith("/teams")) reply(200, { teams: [] });
        else {
          posted.push(body);
          reply(404, { message: "Unexpected" });
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    try {
      const login = await cli(["server", "login", `http://127.0.0.1:${String(port)}`, "--email", "a@b.ch"], { HELLO_ORCA_PASSWORD: "password-1234" });
      expect(login.code).toBe(0);
      expect(readFileSync(join(base, "config", "session.json"), "utf8")).not.toContain("password-1234");
      expect((await cli(["server", "use", "app"])).code).toBe(0);
      const unknown = await cli(["server", "delegate", "@nobody", "hi"]);
      expect(unknown.code).toBe(2);
      expect(posted).toEqual([]);
    } finally {
      server.close();
    }
  });
});
