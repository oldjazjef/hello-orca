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

describe("Anmeldestatus", () => {
  it("ohne Login fehlt er, mit Login auf dem Rechner gilt der Rechner, ein hello-orca-Login hat Vorrang", () => {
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

  it("ein Claude-Token läuft nach einem Jahr ab und gilt zwei Wochen vorher als «läuft ab»", () => {
    const soon = computeStatuses(input({ orca: { claude: { savedAt: "2025-12-15T00:00:00.000Z", expiresAt: "2026-12-15T00:00:00.000Z" } } }));
    expect(soon[0]?.state).toBe("expiring");
    const past = computeStatuses(input({ orca: { claude: { savedAt: "2025-12-01T00:00:00.000Z", expiresAt: "2026-12-01T00:00:00.000Z" } } }));
    expect(past[0]?.state).toBe("expired");
  });

  it("eine Abweisung macht den Login «abgelaufen», bis der Rechner neu anmeldet oder in hello-orca angemeldet wird", () => {
    const rejection = { at: "2026-12-08T11:00:00.000Z", source: "host" as const, detail: "OAuth session expired" };
    const rejected = input({ host: { claude: PRESENT, codex: NONE, github: NONE }, rejections: { claude: rejection } });
    expect(computeStatuses(rejected)[0]).toMatchObject({ state: "expired", detail: "OAuth session expired" });
    expect(staleRejections(rejected)).toEqual([]);
    const renewed = { ...rejected, host: { ...rejected.host, claude: { exists: true, modifiedMs: Date.parse("2026-12-08T11:30:00.000Z") } } };
    expect(staleRejections(renewed)).toEqual(["claude"]);
    const switched = { ...rejected, orca: { claude: { savedAt: NOW.toISOString() } } };
    expect(staleRejections(switched)).toEqual(["claude"]);
  });

  it("liest Konto und Erneuerung aus den Dateien der CLIs, ohne Zugangsdaten herauszugeben", () => {
    expect(codexAccount(codexAuth("2026-12-01T00:00:00Z"))).toBe("eme@example.com");
    expect(codexAccount("kein json")).toBeUndefined();
    expect(codexLastRefresh(codexAuth("2026-12-01T00:00:00Z"))).toBe(Date.parse("2026-12-01T00:00:00Z"));
    expect(githubAccount("github.com:\n    git_protocol: https\n    users:\n        oldjazjef:\n            oauth_token: gho_x\n    user: oldjazjef\n")).toBe("oldjazjef");
  });
});

describe("LoginStore", () => {
  it("speichert Zugangsdaten mit Modus 0600 und vergisst eine Abweisung nach neuer Anmeldung", () => {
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

    store.saveLogin("claude", "sk-ant-oat01-geheim", { expiresAt: "2027-12-08T12:00:00.000Z" });
    expect(store.statuses()[0]).toMatchObject({ source: "orca", state: "ok", expiresAt: "2027-12-08T12:00:00.000Z" });
    expect(store.secret("claude")).toBe("sk-ant-oat01-geheim");
    expect(statSync(join(dir, "claude-token")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, "state.json"), "utf8")).not.toContain("geheim");
    expect(changes).toBe(2);
  });
});

describe("Login-Ausgabe der CLIs", () => {
  it("findet Link und Fehler in der echten Ausgabe von `claude setup-token` (2.1.337)", () => {
    const raw = readFileSync(new URL("./fixtures/claude-setup-token.out", import.meta.url), "utf8");
    const parsed = parseLoginOutput("claude", raw);
    expect(parsed.url).toMatch(/^https:\/\/claude\.ai\/oauth\/authorize\?/);
    expect(parsed.error).toMatch(/^That code wasn't accepted/);
    expect(parsed.secret).toBeUndefined();
    expect(stripTerminal(raw)).toContain("Paste code here if prompted");
  });

  it("nimmt das Claude-Token erst, wenn es vollständig gelesen ist", () => {
    const token = `sk-ant-oat01-${"a".repeat(80)}`;
    expect(parseLoginOutput("claude", `Your OAuth token: ${token}`).secret).toBeUndefined();
    expect(parseLoginOutput("claude", `Your OAuth token: ${token}\r\n`).secret).toBe(token);
    expect(parseLoginOutput("claude", `Your OAuth token: ${token}`, true).secret).toBe(token);
  });

  it("liest Link und Gerätecode von Codex und GitHub sowie die Zugangsdaten zwischen den Markierungen", () => {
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

  it("zeigt nur Links des Anbieters an", () => {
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

describe("Anmeldeablauf", () => {
  it("Claude: Link anzeigen, Code eintippen, Token speichern; das Token steht in keiner Meldung", async () => {
    const { store, process, manager, reports } = flowSetup();
    manager.start(FLOW, "claude", (report) => reports.push(report));
    process.emit("Browser didn't open? Use the URL below\nhttps://claude.ai/oauth/authorize?abc\nPaste code here if prompted\n> ");
    expect(reports.at(-1)).toMatchObject({ state: "waiting", url: "https://claude.ai/oauth/authorize?abc", needsCode: true });

    manager.submitCode(FLOW, "code#state", (report) => reports.push(report));
    // Enter getrennt vom Code, sonst behandelt Claude Code beides als Einfügen und schickt nie ab.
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

  it("Claude: ein falscher Code beendet den Ablauf mit verständlichem Fehler", async () => {
    const { process, manager, reports } = flowSetup();
    manager.start(FLOW, "claude", (report) => reports.push(report));
    process.emit("https://claude.ai/oauth/authorize?abc\n");
    manager.submitCode(FLOW, "falsch", (report) => reports.push(report));
    process.emit("× OAuth error: That code wasn't accepted.\nPress Enter to retry\n");
    await Promise.resolve();
    expect(reports.at(-1)).toMatchObject({ state: "failed", error: "Claude hat den Code nicht angenommen: That code wasn't accepted." });
  });

  it("Claude: ein unvollständiger Code beendet den Ablauf mit Hinweis statt zu hängen", async () => {
    const { process, manager, reports } = flowSetup();
    manager.start(FLOW, "claude", (report) => reports.push(report));
    process.emit("https://claude.ai/oauth/authorize?abc\n");
    manager.submitCode(FLOW, "abc", (report) => reports.push(report));
    process.emit("✘ That doesn't look like the full code.\nCopy all of it, including the # in the middle.\n");
    await Promise.resolve();
    expect(reports.at(-1)).toMatchObject({ state: "failed" });
    expect(reports.at(-1)?.error).toContain("unvollständig");
  });

  it("Codex: Gerätecode anzeigen, nach Erfolg auth.json übernehmen", async () => {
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

  it("endet die CLI ohne Ergebnis, schlägt der Ablauf mit Hinweis fehl", async () => {
    const { process, manager, reports } = flowSetup();
    manager.start(FLOW, "codex", (report) => reports.push(report));
    process.emit("Error logging in: device code login is not enabled\n");
    process.exit(1);
    await process.exited;
    await Promise.resolve();
    expect(reports.at(-1)).toMatchObject({ state: "failed", error: "device code login is not enabled (Code 1)" });
  });

  it("Abbrechen stoppt den Container", async () => {
    const { process, manager, reports } = flowSetup();
    manager.start(FLOW, "github", (report) => reports.push(report));
    manager.cancel(FLOW, (report) => reports.push(report));
    await Promise.resolve();
    expect(reports.at(-1)?.state).toBe("cancelled");
    expect(process.stopped).toBe(true);
  });
});

describe("Logins vor jedem Job", () => {
  function syncSetup(containerCodex = ""): { store: LoginStore; exec: FakeExec; sync: RunnerLoginSync } {
    const home = mkdtempSync(join(tmpdir(), "orca-home-"));
    mkdirSync(join(home, ".claude"));
    const store = new LoginStore(mkdtempSync(join(tmpdir(), "orca-logins-")), { claude: join(home, ".claude", "x"), codex: join(home, "c"), github: join(home, "g") }, () => NOW);
    const exec = new FakeExec((argv) => (argv[3] === "orca-login" && argv[4] === ".codex/auth.json" && argv[2]?.includes("cat") === true ? { stdout: containerCodex } : {}));
    return { store, exec, sync: new RunnerLoginSync(store, exec, silent) };
  }

  it("ohne hello-orca-Login übernimmt der Container die Logins des Rechners, sobald sie neuer sind", async () => {
    const { exec, sync } = syncSetup();
    await sync.prepare("orca-runner-1");
    expect(exec.calls).toHaveLength(1);
    expect(exec.calls[0]?.argv.slice(-2)).toEqual(["1", "1"]);
  });

  it("mit hello-orca-Login geht das Claude-Token per Standardeingabe in den Container, nie als Argument", async () => {
    const { store, exec, sync } = syncSetup();
    store.saveLogin("claude", "sk-ant-oat01-geheim\n", {});
    const seen: { argv: readonly string[]; stdin: string | undefined }[] = [];
    const original = exec.start.bind(exec);
    exec.start = (container, argv, options) => {
      seen.push({ argv, stdin: options?.stdin });
      return original(container, argv, options);
    };
    await sync.prepare("orca-runner-1");
    expect(seen[0]?.argv.slice(-2)).toEqual(["0", "1"]);
    const write = seen.find((call) => call.argv.includes(CLAUDE_TOKEN_FILE));
    expect(write?.stdin).toBe("sk-ant-oat01-geheim");
    expect(seen.some((call) => call.argv.join(" ").includes("geheim"))).toBe(false);
  });

  it("der GitHub-Login des hello-orca-Logins gelangt nie in den Container des Agents", async () => {
    const { store, exec, sync } = syncSetup();
    store.saveLogin("github", "github.com:\n    oauth_token: gho_geheim\n", {});
    const stdins: (string | undefined)[] = [];
    const original = exec.start.bind(exec);
    exec.start = (container, argv, options) => {
      stdins.push(options?.stdin);
      return original(container, argv, options);
    };
    await sync.prepare("orca-runner-1");
    expect(exec.calls.some((call) => call.argv.includes("gh") || call.argv.includes(".config/gh/hosts.yml"))).toBe(false);
    expect(stdins.some((stdin) => stdin?.includes("gho_geheim") === true)).toBe(false);
  });

  it("gleicht vor jedem Job den Staging-Ordner der CLI-Logins ab und meldet Probleme", async () => {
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

  it("Codex: der neuere Stand gewinnt; ein im Runner erneuerter Login wird auf den Host übernommen", async () => {
    const older = codexAuth("2026-12-01T00:00:00Z");
    const newer = codexAuth("2026-12-08T00:00:00Z");
    const { store, sync } = syncSetup(newer);
    store.saveLogin("codex", older, {});
    await sync.collect("orca-runner-1");
    expect(store.secret("codex")).toBe(newer);
  });

  it("Claude startet mit dem Token aus dem Container", () => {
    expect(withClaudeToken(["claude", "-p"])).toEqual(["sh", "-c", expect.stringContaining("CLAUDE_CODE_OAUTH_TOKEN"), "orca-claude", "claude", "-p"]);
  });

  it("erkennt abgewiesene Logins an den Meldungen der CLIs", () => {
    expect(detectLoginFailure("claude", ["Failed to authenticate: OAuth session expired and could not be refreshed"])).toMatch(/OAuth session expired/);
    expect(detectLoginFailure("claude", [undefined, "API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\"}}"])).toBeDefined();
    expect(detectLoginFailure("codex", ["stream error: unexpected status 401 Unauthorized: refresh_token_reused"])).toBeDefined();
    expect(detectLoginFailure("claude", ["Das Rundenlimit wurde erreicht", "TypeError: x is undefined"])).toBeUndefined();
  });
});
