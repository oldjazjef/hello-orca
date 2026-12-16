import { mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LoginFlowMessage } from "@orca/protocol";
import { describe, expect, it } from "vitest";
import { LoginFlowManager, type LoginProcess, parseLoginOutput, stripTerminal } from "../src/login-flow.js";
import { codexAccount, codexLastRefresh, computeStatuses, githubAccount, LoginStore, staleRejections, type StatusInput } from "../src/login-store.js";
import { CLAUDE_TOKEN_FILE, detectLoginFailure, RunnerLoginSync, withClaudeToken } from "../src/login-sync.js";
import { FakeExec } from "./fakes-job.js";

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const NOW = new Date("2026-12-08T12:00:00.000Z");
const NONE = { exists: false, modifiedMs: 0 };
const PRESENT = { exists: true, modifiedMs: Date.parse("2026-12-08T10:00:00.000Z") };

function input(overrides: Partial<StatusInput> = {}): StatusInput {
  return { now: NOW, orca: {}, host: { claude: NONE, codex: NONE, github: NONE }, rejections: {}, ...overrides };
}

function jwt(payload: object): string {
  return ["e30", Buffer.from(JSON.stringify(payload)).toString("base64url"), "sig"].join(".");
}

function codexAuth(lastRefresh: string, email = "eme@example.com"): string {
  return JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: jwt({ email }), access_token: "a", refresh_token: "r" }, last_refresh: lastRefresh });
}

describe("Sign-in status", () => {
  it("without a login it is missing, with a login on the machine the machine counts, a hello-orca login takes precedence", () => {
    const statuses = computeStatuses(
      input({
        host: { claude: PRESENT, codex: PRESENT, github: NONE },
        orca: { codex: { savedAt: NOW.toISOString(), account: "eme@example.com" } },
      }),
    );
    expect(statuses.map((status) => [status.provider, status.source, status.state])).toEqual([
      ["claude", "host", "ok"],
      ["codex", "orca", "ok"],
      ["github", "none", "missing"],
    ]);
    expect(statuses[1]?.account).toBe("eme@example.com");
  });

  it("a Claude token expires after a year and counts as \"expiring\" two weeks beforehand", () => {
    const soon = computeStatuses(input({ orca: { claude: { savedAt: "2025-12-15T00:00:00.000Z", expiresAt: "2026-12-15T00:00:00.000Z" } } }));
    expect(soon[0]?.state).toBe("expiring");
    const past = computeStatuses(input({ orca: { claude: { savedAt: "2025-12-01T00:00:00.000Z", expiresAt: "2026-12-01T00:00:00.000Z" } } }));
    expect(past[0]?.state).toBe("expired");
  });

  it("a rejection makes the login \"expired\" until the machine signs in again or it is signed in within hello-orca", () => {
    const rejection = { at: "2026-12-08T11:00:00.000Z", source: "host" as const, detail: "OAuth session expired" };
    const rejected = input({ host: { claude: PRESENT, codex: NONE, github: NONE }, rejections: { claude: rejection } });
    expect(computeStatuses(rejected)[0]).toMatchObject({ state: "expired", detail: "OAuth session expired" });
    expect(staleRejections(rejected)).toEqual([]);
    const renewed = { ...rejected, host: { ...rejected.host, claude: { exists: true, modifiedMs: Date.parse("2026-12-08T11:30:00.000Z") } } };
    expect(staleRejections(renewed)).toEqual(["claude"]);
    const switched = { ...rejected, orca: { claude: { savedAt: NOW.toISOString() } } };
    expect(staleRejections(switched)).toEqual(["claude"]);
  });

  it("reads account and renewal from the CLIs' files without leaking credentials", () => {
    expect(codexAccount(codexAuth("2026-12-01T00:00:00Z"))).toBe("eme@example.com");
    expect(codexAccount("no json")).toBeUndefined();
    expect(codexLastRefresh(codexAuth("2026-12-01T00:00:00Z"))).toBe(Date.parse("2026-12-01T00:00:00Z"));
    expect(githubAccount("github.com:\n    git_protocol: https\n    users:\n        oldjazjef:\n            oauth_token: gho_x\n    user: oldjazjef\n")).toBe("oldjazjef");
  });
});

describe("LoginStore", () => {
  it("saves credentials with mode 0600 and forgets a rejection after a new sign-in", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-logins-"));
    const home = mkdtempSync(join(tmpdir(), "orca-home-"));
    const paths = { claude: join(home, "claude.json"), codex: join(home, "codex.json"), github: join(home, "hosts.yml") };
    writeFileSync(paths.claude, "{}");
    utimesSync(paths.claude, new Date("2026-12-08T10:00:00Z"), new Date("2026-12-08T10:00:00Z"));
    const store = new LoginStore(dir, paths, () => NOW);
    let changes = 0;
    store.onChange(() => {
      changes += 1;
    });

    store.reject("claude", "OAuth session expired");
    expect(store.statuses()[0]).toMatchObject({ source: "host", state: "expired" });

    store.saveLogin("claude", "sk-ant-oat01-secret", { expiresAt: "2027-12-08T12:00:00.000Z" });
    expect(store.statuses()[0]).toMatchObject({ source: "orca", state: "ok", expiresAt: "2027-12-08T12:00:00.000Z" });
    expect(store.secret("claude")).toBe("sk-ant-oat01-secret");
    expect(statSync(join(dir, "claude-token")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, "state.json"), "utf8")).not.toContain("secret");
    expect(changes).toBe(2);
  });
});

describe("Login output of the CLIs", () => {
  it("finds link and error in the real output of `claude setup-token` (2.1.337)", () => {
    const raw = readFileSync(new URL("./fixtures/claude-setup-token.out", import.meta.url), "utf8");
    const parsed = parseLoginOutput("claude", raw);
    expect(parsed.url).toMatch(/^https:\/\/claude\.ai\/oauth\/authorize\?/);
    expect(parsed.error).toMatch(/^That code wasn't accepted/);
    expect(parsed.secret).toBeUndefined();
    expect(stripTerminal(raw)).toContain("Paste code here if prompted");
  });

  it("accepts the Claude token only once it has been read completely", () => {
    const token = `sk-ant-oat01-${"a".repeat(80)}`;
    expect(parseLoginOutput("claude", `Your OAuth token: ${token}`).secret).toBeUndefined();
    expect(parseLoginOutput("claude", `Your OAuth token: ${token}\r\n`).secret).toBe(token);
    expect(parseLoginOutput("claude", `Your OAuth token: ${token}`, true).secret).toBe(token);
  });

  it("reads link and device code from Codex and GitHub as well as the credentials between the markers", () => {
    const codex = parseLoginOutput(
      "codex",
      "Follow these steps to sign in with ChatGPT using device code authorization:\n\n1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mAB12-CD34E\u001b[0m\n",
    );
    expect(codex).toMatchObject({ url: "https://auth.openai.com/codex/device", userCode: "AB12-CD34E", secret: undefined });
    const github = parseLoginOutput(
      "github",
      `! First copy your one-time code: 1A2B-3C4D\nOpen this URL to continue in your web browser: https://github.com/login/device\n✓ Authentication complete.\n@@ORCA-LOGIN-RESULT@@${Buffer.from("github.com:\n    user: eme\n").toString("base64")}@@ORCA-LOGIN-END@@\n`,
    );
    expect(github).toMatchObject({ url: "https://github.com/login/device", userCode: "1A2B-3C4D", secret: "github.com:\n    user: eme\n" });
  });

  it("shows only the provider's links", () => {
    expect(parseLoginOutput("codex", "visit https://evil.example.com/codex AB12-CD34E").url).toBeUndefined();
  });
});

class FakeLoginProcess implements LoginProcess {
  readonly written: string[] = [];
  stopped = false;
  private readonly listeners: ((text: string) => void)[] = [];
  private finish: (code: number) => void = () => undefined;
  readonly exited = new Promise<number>((resolve) => {
    this.finish = resolve;
  });

  write(text: string): void {
    this.written.push(text);
  }

  onOutput(listener: (text: string) => void): void {
    this.listeners.push(listener);
  }

  emit(text: string): void {
    for (const listener of this.listeners) {
      listener(text);
    }
  }

  exit(code: number): void {
    this.finish(code);
  }

  stop(): Promise<void> {
    this.stopped = true;
    return Promise.resolve();
  }
}

function flowSetup(): { store: LoginStore; process: FakeLoginProcess; manager: LoginFlowManager; reports: LoginFlowMessage[] } {
  const store = new LoginStore(mkdtempSync(join(tmpdir(), "orca-logins-")), { claude: "/nope/a", codex: "/nope/b", github: "/nope/c" }, () => NOW);
  const process = new FakeLoginProcess();
  const manager = new LoginFlowManager({ store, processes: () => process, logger: silent, now: () => NOW, submitDelayMs: 0 });
  return { store, process, manager, reports: [] };
}

const FLOW = "0b8f7c1e-3c0e-4b5b-9d55-1f9f2c3a4b5c";

describe("Sign-in flow", () => {
  it("Claude: show link, type the code, save the token; the token appears in no message", async () => {
    const { store, process, manager, reports } = flowSetup();
    manager.start(FLOW, "claude", (report) => reports.push(report));
    process.emit("Browser didn't open? Use the URL below\nhttps://claude.ai/oauth/authorize?abc\nPaste code here if prompted\n> ");
    expect(reports.at(-1)).toMatchObject({ state: "waiting", url: "https://claude.ai/oauth/authorize?abc", needsCode: true });

    manager.submitCode(FLOW, "code#state", (report) => reports.push(report));
    // Enter separate from the code, otherwise Claude Code treats both as a paste and never submits.
    expect(process.written).toEqual(["code#state"]);
    expect(reports.at(-1)?.state).toBe("verifying");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(process.written).toEqual(["code#state", "\r"]);

    const token = `sk-ant-oat01-${"b".repeat(90)}`;
    process.emit(`\nYour OAuth token (valid for 1 year):\n\n${token}\n\nStore this token securely.\n`);
    await Promise.resolve();
    expect(reports.at(-1)?.state).toBe("succeeded");
    expect(process.stopped).toBe(true);
    expect(store.secret("claude")).toBe(token);
    expect(store.statuses()[0]).toMatchObject({ source: "orca", state: "ok", expiresAt: "2027-12-08T12:00:00.000Z" });
    expect(JSON.stringify(reports)).not.toContain("sk-ant");
  });

  it("Claude: a wrong code ends the flow with an understandable error", async () => {
    const { process, manager, reports } = flowSetup();
    manager.start(FLOW, "claude", (report) => reports.push(report));
    process.emit("https://claude.ai/oauth/authorize?abc\n");
    manager.submitCode(FLOW, "wrong", (report) => reports.push(report));
    process.emit("× OAuth error: That code wasn't accepted.\nPress Enter to retry\n");
    await Promise.resolve();
    expect(reports.at(-1)).toMatchObject({ state: "failed", error: "Claude did not accept the code: That code wasn't accepted." });
  });

  it("Claude: an incomplete code ends the flow with a hint instead of hanging", async () => {
    const { process, manager, reports } = flowSetup();
    manager.start(FLOW, "claude", (report) => reports.push(report));
    process.emit("https://claude.ai/oauth/authorize?abc\n");
    manager.submitCode(FLOW, "abc", (report) => reports.push(report));
    process.emit("✘ That doesn't look like the full code.\nCopy all of it, including the # in the middle.\n");
    await Promise.resolve();
    expect(reports.at(-1)).toMatchObject({ state: "failed" });
    expect(reports.at(-1)?.error).toContain("incomplete");
  });

  it("Codex: show device code, adopt auth.json after success", async () => {
    const { store, process, manager, reports } = flowSetup();
    manager.start(FLOW, "codex", (report) => reports.push(report));
    process.emit("1. Open https://auth.openai.com/codex/device\n2. Enter AB12-CD34E\n");
    expect(reports.at(-1)).toMatchObject({ state: "waiting", userCode: "AB12-CD34E", needsCode: false });
    const auth = codexAuth("2026-12-08T12:00:00Z");
    process.emit(`Successfully logged in\n@@ORCA-LOGIN-RESULT@@${Buffer.from(auth).toString("base64")}@@ORCA-LOGIN-END@@\n`);
    await Promise.resolve();
    expect(reports.at(-1)?.state).toBe("succeeded");
    expect(store.secret("codex")).toBe(auth);
    expect(store.statuses()[1]).toMatchObject({ source: "orca", account: "eme@example.com" });
  });

  it("if the CLI ends without a result, the flow fails with a hint", async () => {
    const { process, manager, reports } = flowSetup();
    manager.start(FLOW, "codex", (report) => reports.push(report));
    process.emit("Error logging in: device code login is not enabled\n");
    process.exit(1);
    await process.exited;
    await Promise.resolve();
    expect(reports.at(-1)).toMatchObject({ state: "failed", error: "device code login is not enabled (Code 1)" });
  });

  it("cancelling stops the container", async () => {
    const { process, manager, reports } = flowSetup();
    manager.start(FLOW, "github", (report) => reports.push(report));
    manager.cancel(FLOW, (report) => reports.push(report));
    await Promise.resolve();
    expect(reports.at(-1)?.state).toBe("cancelled");
    expect(process.stopped).toBe(true);
  });
});

describe("Logins before every job", () => {
  function syncSetup(containerCodex = ""): { store: LoginStore; exec: FakeExec; sync: RunnerLoginSync } {
    const home = mkdtempSync(join(tmpdir(), "orca-home-"));
    mkdirSync(join(home, ".claude"));
    const store = new LoginStore(mkdtempSync(join(tmpdir(), "orca-logins-")), { claude: join(home, ".claude", "x"), codex: join(home, "c"), github: join(home, "g") }, () => NOW);
    const exec = new FakeExec((argv) => (argv[3] === "orca-login" && argv[4] === ".codex/auth.json" && argv[2]?.includes("cat") === true ? { stdout: containerCodex } : {}));
    return { store, exec, sync: new RunnerLoginSync(store, exec, silent) };
  }

  it("without a hello-orca login the container adopts the machine's logins as soon as they are newer", async () => {
    const { exec, sync } = syncSetup();
    await sync.prepare("orca-runner-1");
    expect(exec.calls).toHaveLength(1);
    expect(exec.calls[0]?.argv.slice(-2)).toEqual(["1", "1"]);
  });

  it("with a hello-orca login the Claude token goes into the container via standard input, never as an argument", async () => {
    const { store, exec, sync } = syncSetup();
    store.saveLogin("claude", "sk-ant-oat01-secret\n", {});
    const seen: { argv: readonly string[]; stdin: string | undefined }[] = [];
    const original = exec.start.bind(exec);
    exec.start = (container, argv, options) => {
      seen.push({ argv, stdin: options?.stdin });
      return original(container, argv, options);
    };
    await sync.prepare("orca-runner-1");
    expect(seen[0]?.argv.slice(-2)).toEqual(["0", "1"]);
    const write = seen.find((call) => call.argv.includes(CLAUDE_TOKEN_FILE));
    expect(write?.stdin).toBe("sk-ant-oat01-secret");
    expect(seen.some((call) => call.argv.join(" ").includes("secret"))).toBe(false);
  });

  it("the GitHub login of the hello-orca login never reaches the agent's container", async () => {
    const { store, exec, sync } = syncSetup();
    store.saveLogin("github", "github.com:\n    oauth_token: gho_secret\n", {});
    const stdins: (string | undefined)[] = [];
    const original = exec.start.bind(exec);
    exec.start = (container, argv, options) => {
      stdins.push(options?.stdin);
      return original(container, argv, options);
    };
    await sync.prepare("orca-runner-1");
    expect(exec.calls.some((call) => call.argv.includes("gh") || call.argv.includes(".config/gh/hosts.yml"))).toBe(false);
    expect(stdins.some((stdin) => stdin?.includes("gho_secret") === true)).toBe(false);
  });

  it("before every job syncs the staging folder of the CLI logins and reports problems", async () => {
    const home = mkdtempSync(join(tmpdir(), "orca-home-"));
    const store = new LoginStore(mkdtempSync(join(tmpdir(), "orca-logins-")), { claude: join(home, "x"), codex: join(home, "c"), github: join(home, "g") }, () => NOW);
    const warnings: string[] = [];
    let refreshed = 0;
    const sync = new RunnerLoginSync(store, new FakeExec(() => ({})), { ...silent, warn: (message: string) => warnings.push(message) }, () => {
      refreshed += 1;
      return [".claude/settings.json: EACCES"];
    });
    await sync.prepare("orca-runner-1");
    expect(refreshed).toBe(1);
    expect(warnings.join("\n")).toContain("settings.json");
  });

  it("Codex: the newer state wins; a login renewed in the runner is adopted to the host", async () => {
    const older = codexAuth("2026-12-01T00:00:00Z");
    const newer = codexAuth("2026-12-08T00:00:00Z");
    const { store, sync } = syncSetup(newer);
    store.saveLogin("codex", older, {});
    await sync.collect("orca-runner-1");
    expect(store.secret("codex")).toBe(newer);
  });

  it("Claude starts with the token from the container", () => {
    expect(withClaudeToken(["claude", "-p"])).toEqual(["sh", "-c", expect.stringContaining("CLAUDE_CODE_OAUTH_TOKEN"), "orca-claude", "claude", "-p"]);
  });

  it("detects rejected logins by the CLIs' messages", () => {
    expect(detectLoginFailure("claude", ["Failed to authenticate: OAuth session expired and could not be refreshed"])).toMatch(/OAuth session expired/);
    expect(detectLoginFailure("claude", [undefined, "API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\"}}"])).toBeDefined();
    expect(detectLoginFailure("codex", ["stream error: unexpected status 401 Unauthorized: refresh_token_reused"])).toBeDefined();
    expect(detectLoginFailure("claude", ["The round limit was reached", "TypeError: x is undefined"])).toBeUndefined();
  });
});
