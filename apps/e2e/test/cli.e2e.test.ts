import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { MOCK_MODEL } from "../src/host-rig.js";
import { CLI_BIN } from "../src/local-runtime.js";
import { MockLlm } from "../src/mock-llm.js";
import { Stack } from "../src/stack.js";

// The `hello-orca` command line (apps/cli) for real: with Claude Code and Codex on this machine against the mock model,
// and against a running server with a host.

const ENTRY = resolve(import.meta.dirname, "../../cli/dist/index.js");

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function run(args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<Run> {
  return new Promise((done) => {
    execFile(process.execPath, [ENTRY, ...args], { cwd, env, timeout: 150_000 }, (error, stdout, stderr) => {
      done({ code: typeof error?.code === "number" ? error.code : error === null ? 0 : 1, stdout, stderr });
    });
  });
}

describe("hello-orca CLI with local agents", () => {
  const llm = new MockLlm();
  let base = "";
  let repo = "";
  let env: NodeJS.ProcessEnv = {};

  beforeAll(async () => {
    const url = await llm.start();
    base = mkdtempSync(join(tmpdir(), "hello-orca-cli-e2e-"));
    repo = join(base, "repo");
    for (const folder of ["repo", "home", "claude", "codex"]) {
      mkdirSync(join(base, folder));
    }
    writeFileSync(
      join(base, "codex", "config.toml"),
      `model_provider = "mock"\n[model_providers.mock]\nname = "mock"\nbase_url = "${url}/v1"\nwire_api = "responses"\n[analytics]\nenabled = false\n`,
    );
    env = {
      PATH: `${CLI_BIN}${delimiter}${process.env["PATH"] ?? ""}`,
      HOME: join(base, "home"),
      CLAUDE_CONFIG_DIR: join(base, "claude"),
      CODEX_HOME: join(base, "codex"),
      ANTHROPIC_BASE_URL: url,
      ANTHROPIC_AUTH_TOKEN: "mock",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
    };
    const git = (...args: string[]): void => void execFileSync("git", args, { cwd: repo, env });
    git("init", "-b", "main");
    git("config", "user.email", "cli@e2e.test");
    git("config", "user.name", "CLI e2e");
    git("commit", "--allow-empty", "-m", "start");
    const member = { model: MOCK_MODEL, role: "Test member" };
    writeFileSync(
      join(repo, "hello-orca.team.json"),
      JSON.stringify({
        planner: "coder",
        members: [
          { ...member, name: "coder", cli: "claude", access: "edit" },
          { ...member, name: "reviewer", cli: "codex", access: "read" },
        ],
      }),
    );
  });

  afterAll(async () => {
    await llm.stop();
    rmSync(base, { recursive: true, force: true });
  });

  it("Claude writes on its own branch, Codex reviews it, a reply resumes the session, merge takes it over", async () => {
    llm.script({
      match: "Create the notes file",
      steps: [
        { kind: "tool", name: "Write", input: { file_path: "notes.txt", content: "v1\n" } },
        { kind: "text", text: "Created notes.txt." },
        { kind: "tool", name: "Read", input: { file_path: "notes.txt" } },
        { kind: "tool", name: "Write", input: { file_path: "notes.txt", content: "v2\n" } },
      ],
      finalText: "Updated notes.txt.",
    });
    llm.script({ match: "Review the notes file", steps: [{ kind: "bash", command: "cat notes.txt" }], finalText: "Looks good." });

    const first = await run(["delegate", "coder", "Create the notes file"], repo, env);
    expect(first.code, first.stdout + first.stderr).toBe(0);
    expect(first.stdout).toContain("Created notes.txt.");
    expect(existsSync(join(repo, "notes.txt"))).toBe(false);

    const review = await run(["delegate", "reviewer", "Review the notes file", "--after", "1"], repo, env);
    expect(review.code, review.stdout + review.stderr).toBe(0);
    expect(review.stdout).toContain("Looks good.");
    expect(llm.callsOf("Review the notes file").at(-1)?.toolResults.join("")).toContain("v1");

    const reply = await run(["reply", "1", "Make it v2"], repo, env);
    expect(reply.code, reply.stdout + reply.stderr).toBe(0);
    expect(reply.stdout).toContain("Updated notes.txt.");
    // The same conversation: the model was asked for later steps of the first script.
    expect(llm.callsOf("Create the notes file").some((call) => call.step >= 3)).toBe(true);

    const merged = await run(["merge", "1"], repo, env);
    expect(merged.code, merged.stdout + merged.stderr).toBe(0);
    expect(readFileSync(join(repo, "notes.txt"), "utf8")).toBe("v2\n");
  });
});

describe("hello-orca CLI against a server", () => {
  const stack = new Stack();
  let config = "";

  beforeAll(async () => {
    await stack.start();
    config = mkdtempSync(join(tmpdir(), "hello-orca-cli-server-"));
  });

  afterAll(async () => {
    await stack.stop();
    rmSync(config, { recursive: true, force: true });
  });

  it("signs in, delegates to a team, follows the job and merges its pull request", async () => {
    const env = { PATH: process.env["PATH"] ?? "", HELLO_ORCA_CONFIG_DIR: config, HELLO_ORCA_PASSWORD: "a-long-e2e-password" };
    const server = async (...args: string[]): Promise<string> => {
      const result = await run(["server", ...args], config, env);
      expect(result.code, `${args.join(" ")}: ${result.stdout}${result.stderr}`).toBe(0);
      return result.stdout;
    };
    const project = await stack.project("Cli", { "README.md": "# Cli\n" });
    stack.rig.llm.script({ match: "Add the about page", steps: [{ kind: "bash", command: "echo about > about.html" }], finalText: "Added about.html." });

    await server("login", stack.api.baseUrl, "--email", "admin@e2e.test");
    await server("use", "Cli");
    expect(await server("team")).toContain("@dev");
    const job = z.object({ number: z.number() }).parse(JSON.parse(await server("delegate", "@dev", "Add the about page", "--json")));
    await server("wait", String(job.number), "--timeout", "120");
    expect(await server("result", String(job.number))).toContain("Added about.html.");
    expect(await server("logs", String(job.number))).toContain("Bash");
    await server("merge", String(job.number));
    await expect.poll(() => stack.rig.github.fileAt(project.repo, "main", "about.html"), { timeout: 30_000 }).toBe("about\n");
  });
});
