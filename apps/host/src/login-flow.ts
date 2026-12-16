import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { type LoginFlowFields, type LoginFlowMessage, type LoginProvider, LoginUrl } from "@orca/protocol";
import { securityOptArgs } from "./docker.js";
import { errorText } from "./errors.js";
import { CLAUDE_TOKEN_LIFETIME_MS, codexAccount, githubAccount, type LoginStore } from "./login-store.js";
import type { Logger } from "./runner-manager.js";

// Anmelden direkt aus hello-orca (ohne Terminal): Der Host startet die Anmeldung der CLI in einem kurzlebigen Container aus dem
// Runner-Image und meldet Link und Gerätecode an den Server; die Person meldet sich im eigenen Browser an.
//
// Geprüft an den gepinnten Versionen (Claude Code 2.1.337, Codex 0.174.0, gh 2.89):
// - Claude: `claude setup-token` erzeugt ein Token für ein Jahr (ohne Refresh-Token, das sich gegenseitig entwerten
//   könnte). Es braucht ein Terminal (`script`), zeigt einen Link auf claude.ai und wartet auf den Code, den claude.ai nach
//   der Anmeldung anzeigt («Paste code here»). Bei einem falschen Code: «OAuth error: …».
// - Codex: `codex login --device-auth` zeigt einen Link (auth.openai.com) und einen Gerätecode und wartet selbst.
// - GitHub: `gh auth login --web` ohne Terminal zeigt «one-time code» und Link (github.com/login/device) und wartet selbst.
// Nach Erfolg gibt das Skript die Zugangsdaten zwischen Markierungen base64-kodiert aus; nur der Host liest sie.

const RESULT_START = "@@ORCA-LOGIN-RESULT@@";
const RESULT_END = "@@ORCA-LOGIN-END@@";
/** Wie lange ein Ablauf höchstens offen bleibt (Codex-Gerätecodes gelten 15 Minuten). */
export const LOGIN_FLOW_TIMEOUT_MS = 15 * 60 * 1000;
/** Höchstens so viel Ausgabe wird für die Auswertung behalten. */
const MAX_BUFFER = 256 * 1024;

/** Shell-Skripte im Login-Container; `$HOME` ist ein frischer Ordner im kurzlebigen Container. */
export const LOGIN_SCRIPTS: Readonly<Record<LoginProvider, string>> = {
  claude: 'cd "$HOME" && exec script -qfec "stty cols 4000 rows 50 2>/dev/null; exec claude setup-token" /dev/null',
  codex: `set -e; cd "$HOME"; codex login --device-auth; printf '\\n${RESULT_START}'; base64 -w0 "$HOME/.codex/auth.json"; printf '${RESULT_END}\\n'`,
  github: `set -e; cd "$HOME"; export GH_CONFIG_DIR="$HOME/.gh"; gh auth login --web --hostname github.com --git-protocol https --skip-ssh-key --insecure-storage --scopes workflow </dev/null; printf '\\n${RESULT_START}'; base64 -w0 "$GH_CONFIG_DIR/hosts.yml"; printf '${RESULT_END}\\n'`,
};

/* eslint-disable no-control-regex -- Hier werden gerade die Steuerzeichen eines Terminals (ESC, BEL) erkannt. */

/** Entfernt Steuersequenzen eines Terminals; Cursor-Sprünge nach rechts werden zu Leerzeichen. */
export function stripTerminal(text: string): string {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-9;?]*[CG]/g, " ")
    .replace(/\u001b\[[0-9;?<>=]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[()][0-9A-Za-z]/g, "")
    .replace(/\u001b[=>78]/g, "")
    .replace(/\r/g, "");
}

/* eslint-enable no-control-regex */

/** Was aus der bisherigen Ausgabe eines Ablaufs hervorgeht. */
export interface ParsedLoginOutput {
  readonly url: string | undefined;
  readonly userCode: string | undefined;
  /** Zugangsdaten, sobald sie vollständig in der Ausgabe stehen. */
  readonly secret: string | undefined;
  /** Fehlermeldung der CLI (z. B. falscher Code). */
  readonly error: string | undefined;
}

const CLAUDE_TOKEN = /sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,}/;
const DEVICE_CODE = /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/;

function firstUrl(text: string, host: RegExp): string | undefined {
  for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    const candidate = match[0].replace(/[.,;)]+$/, "");
    if (host.test(new URL(candidate).hostname) && LoginUrl.safeParse(candidate).success) {
      return candidate;
    }
  }
  return undefined;
}

function resultOf(text: string): string | undefined {
  const start = text.indexOf(RESULT_START);
  const end = text.indexOf(RESULT_END, start + RESULT_START.length);
  if (start < 0 || end < 0) {
    return undefined;
  }
  const encoded = text.slice(start + RESULT_START.length, end).trim();
  return /^[A-Za-z0-9+/=]+$/.test(encoded) ? Buffer.from(encoded, "base64").toString("utf8") : undefined;
}

/** Wertet die (bereinigte) Ausgabe eines Ablaufs aus. Rein, damit es ohne Docker testbar ist. */
export function parseLoginOutput(provider: LoginProvider, raw: string, final = false): ParsedLoginOutput {
  const text = stripTerminal(raw);
  switch (provider) {
    case "claude": {
      const token = CLAUDE_TOKEN.exec(text);
      // Das Token gilt erst als vollständig, wenn danach noch etwas kommt (sonst ist es evtl. erst teilweise gelesen).
      const complete = token !== null && (final || token.index + token[0].length < text.length);
      const error =
        /OAuth error:\s*([^\n]+)/.exec(text)?.[1]?.trim() ??
        (/doesn't\s*look\s*like\s*the\s*full\s*code/i.test(text) ? "Der Code ist unvollständig. Bitte den ganzen Code kopieren, auch den Teil nach dem #." : undefined);
      return { url: firstUrl(text, /(^|\.)claude\.(ai|com)$|(^|\.)anthropic\.com$/), userCode: undefined, secret: complete ? token[0] : undefined, error };
    }
    case "codex":
      return {
        url: firstUrl(text, /(^|\.)openai\.com$|(^|\.)chatgpt\.com$/),
        userCode: DEVICE_CODE.exec(text)?.[1],
        secret: resultOf(text),
        error: /Error logging in:\s*([^\n]+)/.exec(text)?.[1]?.trim(),
      };
    case "github":
      return {
        url: firstUrl(text, /(^|\.)github\.com$/),
        userCode: /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(text)?.[1],
        secret: resultOf(text),
        error: /failed to authenticate[^\n]*|error[^\n]*/i.exec(text)?.[0]?.trim(),
      };
  }
}

/** Ein laufender Login-Container; als Schnittstelle, damit Tests ohne Docker auskommen. */
export interface LoginProcess {
  write(text: string): void;
  onOutput(listener: (text: string) => void): void;
  readonly exited: Promise<number>;
  stop(): Promise<void>;
}

export type LoginProcessFactory = (provider: LoginProvider, flowId: string) => LoginProcess;

export interface LoginContainerOptions {
  readonly image: string;
  /** `uid:gid` wie bei den Runnern; `undefined` unter Windows. */
  readonly user: string | undefined;
}

/** Startet den Login-Container mit `docker run --rm -i` (ohne Shell auf dem Host, Argumente als Liste). */
export function dockerLoginProcess(options: LoginContainerOptions): LoginProcessFactory {
  return (provider, flowId) => {
    const name = `orca-login-${flowId}`;
    const args = ["run", "--rm", "-i", "--name", name, "--label", "orca.login=true", "--env", "HOME=/tmp/orca-login", "--entrypoint", "sh", ...securityOptArgs([])];
    if (options.user !== undefined) {
      args.push("--user", options.user);
    }
    args.push(options.image, "-c", `mkdir -p "$HOME" && ${LOGIN_SCRIPTS[provider]}`);
    const child: ChildProcessWithoutNullStreams = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    const listeners = new Set<(text: string) => void>();
    const out = new StringDecoder("utf8");
    const err = new StringDecoder("utf8");
    const emit = (text: string): void => {
      for (const listener of listeners) {
        listener(text);
      }
    };
    child.stdout.on("data", (chunk: Buffer) => {
      emit(out.write(chunk));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      emit(err.write(chunk));
    });
    child.stdin.on("error", () => undefined);
    const exited = new Promise<number>((resolve) => {
      child.on("error", () => {
        resolve(127);
      });
      child.on("close", (code) => {
        resolve(code ?? 1);
      });
    });
    return {
      write: (text) => {
        child.stdin.write(text);
      },
      onOutput: (listener) => {
        listeners.add(listener);
      },
      exited,
      stop: async () => {
        await new Promise<void>((resolve) => {
          const remover = spawn("docker", ["rm", "--force", name], { stdio: "ignore" });
          remover.on("error", () => {
            resolve();
          });
          remover.on("close", () => {
            resolve();
          });
        });
        child.kill("SIGTERM");
      },
    };
  };
}

interface ActiveFlow {
  readonly provider: LoginProvider;
  readonly process: LoginProcess;
  readonly timer: NodeJS.Timeout;
  fields: LoginFlowFields;
  output: string;
  finished: boolean;
}

export interface LoginFlowManagerOptions {
  readonly store: LoginStore;
  readonly processes: LoginProcessFactory;
  readonly logger: Logger;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
  /** Pause zwischen Code und Enter (Standard `SUBMIT_DELAY_MS`). */
  readonly submitDelayMs?: number;
}

/**
 * Claude Code erkennt schnelle Eingaben als Einfügen: Kommt ein langer Code samt `\r` in einem Stück, landet das `\r`
 * im Eingabefeld und die Eingabe wird nie abgeschickt («Wird geprüft …» ohne Ende). Darum Enter getrennt und etwas später.
 */
export const SUBMIT_DELAY_MS = 500;

/** Hinweise je Anbieter, wenn die CLI ohne verständliche Meldung endet. */
const FAILURE_HINTS: Readonly<Record<LoginProvider, string>> = {
  claude: "Die Anmeldung bei Claude ist nicht zustande gekommen.",
  codex: "Die Anmeldung bei Codex ist nicht zustande gekommen. Ist in den ChatGPT-Einstellungen die Anmeldung per Gerätecode für Codex erlaubt?",
  github: "Die Anmeldung bei GitHub ist nicht zustande gekommen.",
};

/**
 * Führt Anmeldeabläufe aus: höchstens einer je Anbieter gleichzeitig. Meldet jeden Zwischenstand über `report`. Die
 * Zugangsdaten landen nur im `LoginStore`; in Meldungen und Protokoll stehen sie nie.
 */
export class LoginFlowManager {
  private readonly flows = new Map<string, ActiveFlow>();

  constructor(private readonly options: LoginFlowManagerOptions) {}

  start(flowId: string, provider: LoginProvider, report: (message: LoginFlowMessage) => void): void {
    if (this.flows.has(flowId)) {
      return;
    }
    for (const [otherId, other] of this.flows) {
      if (other.provider === provider) {
        void this.finish(otherId, { state: "cancelled", needsCode: false }, () => undefined);
      }
    }
    let process: LoginProcess;
    try {
      process = this.options.processes(provider, flowId);
    } catch (error) {
      report({ type: "loginFlow", flowId, provider, state: "failed", needsCode: false, error: `Die Anmeldung liess sich nicht starten: ${errorText(error)}` });
      return;
    }
    const timer = setTimeout(() => {
      void this.finish(flowId, { state: "failed", needsCode: false, error: "Die Anmeldung hat zu lange gedauert. Bitte neu starten." }, report);
    }, this.options.timeoutMs ?? LOGIN_FLOW_TIMEOUT_MS);
    timer.unref();
    const flow: ActiveFlow = { provider, process, timer, fields: { state: "starting", needsCode: provider === "claude" }, output: "", finished: false };
    this.flows.set(flowId, flow);
    report(this.message(flowId, flow));
    this.options.logger.info(`Anmeldung bei ${provider} gestartet.`);
    process.onOutput((text) => {
      flow.output = (flow.output + text).slice(-MAX_BUFFER);
      this.evaluate(flowId, flow, report);
    });
    void process.exited.then((code) => {
      if (flow.finished) {
        return;
      }
      const parsed = parseLoginOutput(provider, flow.output, true);
      if (parsed.secret !== undefined) {
        this.succeed(flowId, flow, parsed.secret, report);
        return;
      }
      const error = parsed.error ?? FAILURE_HINTS[provider];
      void this.finish(flowId, { state: "failed", needsCode: false, error: code === 0 ? error : `${error} (Code ${String(code)})` }, report);
    });
  }

  /** Bestätigungscode der Person (Claude); wird in die CLI getippt und nirgends gespeichert. */
  submitCode(flowId: string, code: string, report: (message: LoginFlowMessage) => void): void {
    const flow = this.flows.get(flowId);
    if (flow === undefined || flow.finished || !flow.fields.needsCode) {
      return;
    }
    // Frühere Ausgabe (inkl. einer Fehlermeldung zu einem vorherigen Code) gilt nicht mehr.
    flow.output = "";
    flow.process.write(code);
    flow.fields = { ...flow.fields, state: "verifying" };
    report(this.message(flowId, flow));
    const enter = setTimeout(() => {
      if (!flow.finished) {
        flow.process.write("\r");
      }
    }, this.options.submitDelayMs ?? SUBMIT_DELAY_MS);
    enter.unref();
  }

  cancel(flowId: string, report: (message: LoginFlowMessage) => void): void {
    void this.finish(flowId, { state: "cancelled", needsCode: false }, report);
  }

  /** Bricht alle Abläufe ab (Daemon wird beendet). */
  async stopAll(): Promise<void> {
    await Promise.all([...this.flows.keys()].map((flowId) => this.finish(flowId, { state: "cancelled", needsCode: false }, () => undefined)));
  }

  private evaluate(flowId: string, flow: ActiveFlow, report: (message: LoginFlowMessage) => void): void {
    if (flow.finished) {
      return;
    }
    const parsed = parseLoginOutput(flow.provider, flow.output);
    if (parsed.secret !== undefined) {
      this.succeed(flowId, flow, parsed.secret, report);
      return;
    }
    if (flow.provider === "claude" && parsed.error !== undefined && flow.fields.state === "verifying") {
      // Falscher oder abgelaufener Code: Claude bietet einen neuen Versuch an; hello-orca startet den Ablauf sauber neu.
      void this.finish(flowId, { state: "failed", needsCode: false, error: `Claude hat den Code nicht angenommen: ${parsed.error}` }, report);
      return;
    }
    if (flow.fields.state === "starting" && parsed.url !== undefined && (flow.provider === "claude" || parsed.userCode !== undefined)) {
      flow.fields = {
        state: "waiting",
        url: parsed.url,
        needsCode: flow.provider === "claude",
        ...(parsed.userCode === undefined ? {} : { userCode: parsed.userCode }),
      };
      report(this.message(flowId, flow));
    }
  }

  private succeed(flowId: string, flow: ActiveFlow, secret: string, report: (message: LoginFlowMessage) => void): void {
    try {
      const now = (this.options.now ?? (() => new Date()))();
      switch (flow.provider) {
        case "claude":
          this.options.store.saveLogin("claude", secret, { expiresAt: new Date(now.getTime() + CLAUDE_TOKEN_LIFETIME_MS).toISOString() });
          break;
        case "codex": {
          const account = codexAccount(secret);
          this.options.store.saveLogin("codex", secret, account === undefined ? {} : { account });
          break;
        }
        case "github": {
          const account = githubAccount(secret);
          this.options.store.saveLogin("github", secret, account === undefined ? {} : { account });
          break;
        }
      }
    } catch (error) {
      void this.finish(flowId, { state: "failed", needsCode: false, error: `Der Login konnte nicht gespeichert werden: ${errorText(error)}` }, report);
      return;
    }
    this.options.logger.info(`Anmeldung bei ${flow.provider} erfolgreich; der Login gilt ab dem nächsten Job.`);
    void this.finish(flowId, { state: "succeeded", needsCode: false }, report);
  }

  private async finish(flowId: string, fields: LoginFlowFields, report: (message: LoginFlowMessage) => void): Promise<void> {
    const flow = this.flows.get(flowId);
    if (flow === undefined || flow.finished) {
      return;
    }
    flow.finished = true;
    flow.fields = fields;
    clearTimeout(flow.timer);
    this.flows.delete(flowId);
    report(this.message(flowId, flow));
    if (fields.state === "failed") {
      this.options.logger.warn(`Anmeldung bei ${flow.provider} fehlgeschlagen: ${fields.error ?? "unbekannt"}`);
    }
    await flow.process.stop().catch(() => undefined);
  }

  private message(flowId: string, flow: ActiveFlow): LoginFlowMessage {
    return { type: "loginFlow", flowId, provider: flow.provider, ...flow.fields };
  }
}
