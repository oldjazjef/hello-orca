import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { type LoginFlowFields, type LoginFlowMessage, type LoginProvider, LoginUrl } from "@orca/protocol";
import { securityOptArgs } from "./docker.js";
import { errorText } from "./errors.js";
import { CLAUDE_TOKEN_LIFETIME_MS, codexAccount, githubAccount, type LoginStore } from "./login-store.js";
import type { Logger } from "./runner-manager.js";

// Signing in directly from hello-orca (without a terminal): the host starts the CLI's sign-in in a short-lived container from the
// runner image and reports link and device code to the server; the person signs in in their own browser.
//
// Checked against the pinned versions (Claude Code 2.1.337, Codex 0.174.0, gh 2.89):
// - Claude: `claude setup-token` generates a token for one year (without a refresh token, which could invalidate each other).
//   It needs a terminal (`script`), shows a link on claude.ai and waits for the code that claude.ai shows after
//   signing in ("Paste code here"). On a wrong code: "OAuth error: …".
// - Codex: `codex login --device-auth` shows a link (auth.openai.com) and a device code and waits by itself.
// - GitHub: `gh auth login --web` without a terminal shows "one-time code" and link (github.com/login/device) and waits by itself.
// On success the script outputs the credentials base64-encoded between markers; only the host reads them.

const RESULT_START = "@@ORCA-LOGIN-RESULT@@";
const RESULT_END = "@@ORCA-LOGIN-END@@";
/** How long a flow stays open at most (Codex device codes are valid for 15 minutes). */
export const LOGIN_FLOW_TIMEOUT_MS = 15 * 60 * 1000;
/** At most this much output is kept for evaluation. */
const MAX_BUFFER = 256 * 1024;

/** Shell scripts in the login container; `$HOME` is a fresh folder in the short-lived container. */
export const LOGIN_SCRIPTS: Readonly<Record<LoginProvider, string>> = {
  claude: 'cd "$HOME" && exec script -qfec "stty cols 4000 rows 50 2>/dev/null; exec claude setup-token" /dev/null',
  codex: `set -e; cd "$HOME"; codex login --device-auth; printf '\\n${RESULT_START}'; base64 -w0 "$HOME/.codex/auth.json"; printf '${RESULT_END}\\n'`,
  github: `set -e; cd "$HOME"; export GH_CONFIG_DIR="$HOME/.gh"; gh auth login --web --hostname github.com --git-protocol https --skip-ssh-key --insecure-storage --scopes workflow </dev/null; printf '\\n${RESULT_START}'; base64 -w0 "$GH_CONFIG_DIR/hosts.yml"; printf '${RESULT_END}\\n'`,
};

/* eslint-disable no-control-regex -- Here the control characters of a terminal (ESC, BEL) are detected. */

/** Removes control sequences of a terminal; cursor jumps to the right become spaces. */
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

/** What emerges from a flow's output so far. */
export interface ParsedLoginOutput {
  readonly url: string | undefined;
  readonly userCode: string | undefined;
  /** Credentials, as soon as they are completely in the output. */
  readonly secret: string | undefined;
  /** Error message of the CLI (e.g. wrong code). */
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

/** Evaluates the (cleaned) output of a flow. Pure so that it is testable without Docker. */
export function parseLoginOutput(provider: LoginProvider, raw: string, final = false): ParsedLoginOutput {
  const text = stripTerminal(raw);
  switch (provider) {
    case "claude": {
      const token = CLAUDE_TOKEN.exec(text);
      // The token only counts as complete if something follows it (otherwise it may only have been read partially).
      const complete = token !== null && (final || token.index + token[0].length < text.length);
      const error =
        /OAuth error:\s*([^\n]+)/.exec(text)?.[1]?.trim() ??
        (/doesn't\s*look\s*like\s*the\s*full\s*code/i.test(text) ? "The code is incomplete. Please copy the whole code, including the part after the #." : undefined);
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

/** A running login container; as an interface so that tests manage without Docker. */
export interface LoginProcess {
  write(text: string): void;
  onOutput(listener: (text: string) => void): void;
  readonly exited: Promise<number>;
  stop(): Promise<void>;
}

export type LoginProcessFactory = (provider: LoginProvider, flowId: string) => LoginProcess;

export interface LoginContainerOptions {
  readonly image: string;
  /** `uid:gid` as with the runners; `undefined` on Windows. */
  readonly user: string | undefined;
}

/** Starts the login container with `docker run --rm -i` (without a shell on the host, arguments as a list). */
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
  /** Pause between code and Enter (default `SUBMIT_DELAY_MS`). */
  readonly submitDelayMs?: number;
}

/**
 * Claude Code treats fast input as a paste: if a long code arrives together with `\r` in one piece, the `\r` ends up
 * in the input field and the input is never submitted ("Checking ..." without end). So Enter is sent separately and a bit later.
 */
export const SUBMIT_DELAY_MS = 500;

/** Hints per provider if the CLI ends without an understandable message. */
const FAILURE_HINTS: Readonly<Record<LoginProvider, string>> = {
  claude: "Signing in to Claude did not succeed.",
  codex: "Signing in to Codex did not succeed. Is signing in with a device code for Codex allowed in the ChatGPT settings?",
  github: "Signing in to GitHub did not succeed.",
};

/**
 * Runs sign-in flows: at most one per provider at a time. Reports every interim state via `report`. The
 * credentials end up only in the `LoginStore`; they never appear in messages or logs.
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
      report({ type: "loginFlow", flowId, provider, state: "failed", needsCode: false, error: `Sign-in could not be started: ${errorText(error)}` });
      return;
    }
    const timer = setTimeout(() => {
      void this.finish(flowId, { state: "failed", needsCode: false, error: "Signing in took too long. Please start again." }, report);
    }, this.options.timeoutMs ?? LOGIN_FLOW_TIMEOUT_MS);
    timer.unref();
    const flow: ActiveFlow = { provider, process, timer, fields: { state: "starting", needsCode: provider === "claude" }, output: "", finished: false };
    this.flows.set(flowId, flow);
    report(this.message(flowId, flow));
    this.options.logger.info(`Sign-in to ${provider} started.`);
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

  /** Confirmation code of the person (Claude); typed into the CLI and stored nowhere. */
  submitCode(flowId: string, code: string, report: (message: LoginFlowMessage) => void): void {
    const flow = this.flows.get(flowId);
    if (flow === undefined || flow.finished || !flow.fields.needsCode) {
      return;
    }
    // Earlier output (incl. an error message about a previous code) no longer counts.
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

  /** Cancels all flows (daemon is being stopped). */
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
      // Wrong or expired code: Claude offers a new attempt; hello-orca restarts the flow cleanly.
      void this.finish(flowId, { state: "failed", needsCode: false, error: `Claude did not accept the code: ${parsed.error}` }, report);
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
      void this.finish(flowId, { state: "failed", needsCode: false, error: `The login could not be saved: ${errorText(error)}` }, report);
      return;
    }
    this.options.logger.info(`Sign-in to ${flow.provider} successful; the login applies from the next job.`);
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
      this.options.logger.warn(`Sign-in to ${flow.provider} failed: ${fields.error ?? "unknown"}`);
    }
    await flow.process.stop().catch(() => undefined);
  }

  private message(flowId: string, flow: ActiveFlow): LoginFlowMessage {
    return { type: "loginFlow", flowId, provider: flow.provider, ...flow.fields };
  }
}
