import type { JobUsage } from "@orca/protocol";
import type { UsageDelta } from "./stream-json.js";

// Pure functions of the harness plugins in the host: verify command, repair round, predecessor session, redacting of
// secrets and consumption. Nothing here executes anything; `DockerJobExecutor` does that.

/**
 * The verify command as an argument list: the time limit is set by `timeout` (exit code 124), the command itself runs in `sh -c`. The
 * command comes from the project's owners and admins and runs in the isolated runner.
 */
export function verifyArgv(command: string, timeoutSec: number): string[] {
  return ["timeout", "--kill-after=10", String(timeoutSec), "sh", "-c", command];
}

/** The prompt of a repair round: the checks are red; the agent should fix the cause and commit. */
export function repairPrompt(command: string, output: string, round: number, maxRounds: number): string {
  const tail = output.length > 3500 ? `…${output.slice(-3500)}` : output;
  return [
    `The checks "${command}" failed (repair round ${String(round)} of ${String(maxRounds)}).`,
    "Output (end):",
    "```",
    tail,
    "```",
    "Fix the cause in the code. Do not change the verify command, do not skip tests and do not weaken them. Run the command yourself to check the result, and commit your changes.",
  ].join("\n");
}

/** The prompt after an answer that arrived when the agent had already ended its run. */
export function lateAnswerPrompt(answer: string): string {
  return [
    "Your question or review was still open when you ended your run. A human has answered it now:",
    "",
    answer,
    "",
    "Continue your task with this answer. If images were rejected, rework them and request a new review. If nothing is left to do, finish with your summary. If you ask again, wait for the answer, however long it takes.",
  ].join("\n");
}

/** Prompt for the one continuation after the round limit: finish what is started instead of losing it. */
export function roundLimitPrompt(maxTurns: number): string {
  return [
    `You have reached the limit of ${String(maxTurns)} rounds for this job. Your work is still in the working folder, and you get one last continuation.`,
    "",
    "Start nothing new. Bring what you have begun into a working state, run the most important checks once, and commit it if your task includes changes. Combine several commands into one call.",
    "Then finish with your summary and say clearly what is done, what is missing and what you did not check.",
  ].join("\n");
}

// ---------------------------------------------------------------- Detecting the checks of a repository

/** Files whose presence says which checks a repository has. */
const PROBE_FILES = [
  "package.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "bun.lock",
  "bun.lockb",
  "Cargo.toml",
  "go.mod",
  "pyproject.toml",
  "setup.py",
  "setup.cfg",
  "pytest.ini",
  "tox.ini",
  "Makefile",
  "pubspec.yaml",
] as const;

/** Tools in the runner that a detected command may use. */
const PROBE_TOOLS = ["npm", "pnpm", "yarn", "bun", "corepack", "cargo", "go", "python3", "pytest", "make", "flutter", "dart"] as const;

const PACKAGE_JSON_MARKER = "---package.json---";

/**
 * Looks at the worktree (in the runner, `cwd` = worktree): which of `PROBE_FILES` exist, which tools are installed, whether
 * `node_modules` exists, the Makefile targets and at the end `package.json`. Only reads, changes nothing.
 */
export function verifyProbeArgv(): string[] {
  const script = [
    `for f in ${PROBE_FILES.join(" ")}; do [ -e "$f" ] && echo "file:$f"; done`,
    `for t in ${PROBE_TOOLS.join(" ")}; do command -v "$t" >/dev/null 2>&1 && echo "tool:$t"; done`,
    '[ -d node_modules ] && echo "dir:node_modules"',
    "[ -f Makefile ] && sed -n 's/^\\([A-Za-z][A-Za-z0-9_-]*\\):.*/make:\\1/p' Makefile",
    `[ -f package.json ] && { echo "${PACKAGE_JSON_MARKER}"; head -c 200000 package.json; }`,
    "exit 0",
  ].join("\n");
  return ["sh", "-c", script];
}

/** What `verifyProbeArgv` found in a worktree. */
export interface VerifyProbe {
  readonly files: ReadonlySet<string>;
  readonly tools: ReadonlySet<string>;
  readonly nodeModules: boolean;
  readonly makeTargets: ReadonlySet<string>;
  /** The scripts of `package.json` (name → command); empty without (readable) package.json. */
  readonly scripts: ReadonlyMap<string, string>;
}

/** Reads the output of `verifyProbeArgv`. */
export function parseVerifyProbe(stdout: string): VerifyProbe {
  const marker = stdout.indexOf(PACKAGE_JSON_MARKER);
  const head = marker === -1 ? stdout : stdout.slice(0, marker);
  const packageJson = marker === -1 ? "" : stdout.slice(marker + PACKAGE_JSON_MARKER.length);
  const files = new Set<string>();
  const tools = new Set<string>();
  const makeTargets = new Set<string>();
  let nodeModules = false;
  for (const line of head.split("\n").map((entry) => entry.trim())) {
    if (line.startsWith("file:")) {
      files.add(line.slice(5));
    } else if (line.startsWith("tool:")) {
      tools.add(line.slice(5));
    } else if (line.startsWith("make:")) {
      makeTargets.add(line.slice(5));
    } else if (line === "dir:node_modules") {
      nodeModules = true;
    }
  }
  return { files, tools, nodeModules, makeTargets, scripts: packageScripts(packageJson) };
}

function packageScripts(text: string): Map<string, string> {
  const scripts = new Map<string, string>();
  if (text.trim() === "") {
    return scripts;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && "scripts" in parsed) {
      const raw: unknown = parsed.scripts;
      if (typeof raw === "object" && raw !== null) {
        for (const [name, value] of Object.entries(raw)) {
          if (typeof value === "string") {
            scripts.set(name, value);
          }
        }
      }
    }
  } catch {
    // Unreadable package.json: no scripts.
  }
  return scripts;
}

/** npm's placeholder for a missing test script; it always fails and is no check. */
const NPM_PLACEHOLDER_TEST = /no test specified/i;

/** The package.json scripts that count as checks, in the order they run (fast first). */
const TYPECHECK_SCRIPTS = ["typecheck", "type-check", "check-types", "tsc"] as const;

/** The JavaScript package manager of the repository and how it is called (via Corepack if it is not installed). */
function nodeRunner(probe: VerifyProbe): { readonly run: string; readonly install: string } | undefined {
  const has = (tool: string): boolean => probe.tools.has(tool);
  const via = (tool: string): string | undefined => (has(tool) ? tool : has("corepack") ? `corepack ${tool}` : undefined);
  if (probe.files.has("pnpm-lock.yaml")) {
    const pnpm = via("pnpm");
    return pnpm === undefined ? undefined : { run: `${pnpm} run`, install: `${pnpm} install --frozen-lockfile` };
  }
  if (probe.files.has("yarn.lock")) {
    const yarn = via("yarn");
    return yarn === undefined ? undefined : { run: `${yarn} run`, install: `${yarn} install` };
  }
  if (probe.files.has("bun.lock") || probe.files.has("bun.lockb")) {
    return has("bun") ? { run: "bun run", install: "bun install" } : undefined;
  }
  if (!has("npm")) {
    return undefined;
  }
  return { run: "npm run", install: probe.files.has("package-lock.json") ? "npm ci" : "npm install" };
}

/** Checks from package.json: type check, lint, tests; the build only if there is no type check or no tests. */
function nodeChecks(probe: VerifyProbe): string[] {
  if (!probe.files.has("package.json")) {
    return [];
  }
  const runner = nodeRunner(probe);
  if (runner === undefined) {
    return [];
  }
  const script = (name: string): string | undefined => {
    const body = probe.scripts.get(name);
    return body === undefined || body.trim() === "" || (name === "test" && NPM_PLACEHOLDER_TEST.test(body)) ? undefined : name;
  };
  const typecheck = TYPECHECK_SCRIPTS.map(script).find((name) => name !== undefined);
  const lint = script("lint");
  const test = script("test");
  const build = typecheck === undefined || test === undefined ? script("build") : undefined;
  const names = [typecheck, lint, test, build].filter((name): name is string => name !== undefined);
  if (names.length === 0) {
    return [];
  }
  const runs = names.map((name) => `${runner.run} ${name}`);
  return probe.nodeModules ? runs : [runner.install, ...runs];
}

/**
 * Detects the checks of a repository from its files (best practice per ecosystem): JavaScript/TypeScript from the
 * package.json scripts, Rust (`cargo test`), Go (`go vet`, `go test`), Python (`pytest`), Dart/Flutter (`analyze`,
 * `test`), otherwise `make test`/`make check`. Only tools that are installed in the runner are used. `undefined` if nothing
 * fits; then the repository is not checked.
 */
export function detectVerifyCommand(probe: VerifyProbe): string | undefined {
  const has = (tool: string): boolean => probe.tools.has(tool);
  const steps: string[] = [...nodeChecks(probe)];
  if (probe.files.has("Cargo.toml") && has("cargo")) {
    steps.push("cargo test --quiet");
  }
  if (probe.files.has("go.mod") && has("go")) {
    steps.push("go vet ./...", "go test ./...");
  }
  const python = ["pyproject.toml", "setup.py", "setup.cfg", "pytest.ini", "tox.ini"].some((file) => probe.files.has(file));
  if (python && has("pytest")) {
    steps.push("pytest -q");
  }
  if (probe.files.has("pubspec.yaml")) {
    if (has("flutter")) {
      steps.push("flutter analyze", "flutter test");
    } else if (has("dart")) {
      steps.push("dart analyze", "dart test");
    }
  }
  if (steps.length === 0 && probe.files.has("Makefile") && has("make")) {
    const target = ["check", "test"].find((name) => probe.makeTargets.has(name));
    if (target !== undefined) {
      steps.push(`make ${target}`);
    }
  }
  if (steps.length === 0) {
    return undefined;
  }
  // CI=1: test runners do not start in watch mode; Corepack does not ask before downloading.
  return `export CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0; ${steps.join(" && ")}`;
}

/** The detected command without the environment prefix, for reports and prompts. */
export function verifyCommandLabel(command: string): string {
  return command.replace(/^export CI=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0; /, "");
}

/** The directory under which Claude stores the sessions of a working folder: every character except letters and digits becomes `-`. */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

/** A session ID as Claude assigns it (UUID); only such IDs go into file paths. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{7,99}$/;

export function isSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

/**
 * Copies the predecessor's session file into the session directory of the new working folder so that `claude --resume` finds it
 * there. Prints "ok" if the file is there. No shell concatenation with user data: ID and path are arguments.
 */
export function claudeSessionCopyArgv(sessionId: string, cwd: string): string[] {
  if (!isSessionId(sessionId)) {
    return ["false"];
  }
  const script =
    'src=$(ls "$HOME"/.claude/projects/*/"$0".jsonl 2>/dev/null | head -n 1); ' +
    '[ -n "$src" ] || exit 1; ' +
    'dst="$HOME/.claude/projects/$1"; mkdir -p "$dst" && { [ "$src" -ef "$dst/$0.jsonl" ] || cp "$src" "$dst/$0.jsonl"; } && echo ok';
  return ["sh", "-c", script, sessionId, claudeProjectDirName(cwd)];
}

/**
 * Checks that Codex still has the predecessor's session. Codex stores sessions by date, not by working folder
 * (`~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`), so nothing needs to be copied. Prints "ok" if the file is there.
 */
export function codexSessionCheckArgv(sessionId: string): string[] {
  if (!isSessionId(sessionId)) {
    return ["false"];
  }
  const script = 'ls "$HOME"/.codex/sessions/*/*/*/rollout-*"$0".jsonl >/dev/null 2>&1 && echo ok';
  return ["sh", "-c", script, sessionId];
}

/** Replaces secret values in `text` with `***`. Very short values are not redacted (they would destroy the text). */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= 4) {
      result = result.split(secret).join("***");
    }
  }
  return result;
}

/** Adds two counts of tokens written to the cache; `null` only if neither run reported one. */
export function addCacheWrites(a: number | null | undefined, b: number | null | undefined): number | null {
  return (a ?? b) == null ? null : (a ?? 0) + (b ?? 0);
}

/** Sums up the consumption of all runs of a job (first run and repair rounds) and remembers the last session. */
export class UsageTally {
  private cost: number | undefined;
  private input = 0;
  private output = 0;
  private cache = 0;
  private cacheWrite: number | null = null;
  private context: number | null = null;
  private reported = false;
  private session: string | undefined;

  add(run: { readonly usage: UsageDelta | undefined; readonly sessionId: string | undefined; readonly contextTokens?: number | undefined }): void {
    // The size of the conversation is the latest value, not a sum.
    this.context = run.contextTokens ?? this.context;
    if (run.sessionId !== undefined) {
      this.session = run.sessionId;
    }
    if (run.usage === undefined) {
      return;
    }
    this.reported = true;
    this.input += run.usage.inputTokens;
    this.output += run.usage.outputTokens;
    this.cache += run.usage.cacheTokens;
    this.cacheWrite = addCacheWrites(this.cacheWrite, run.usage.cacheWriteTokens);
    if (run.usage.costUsd !== undefined) {
      this.cost = (this.cost ?? 0) + run.usage.costUsd;
    }
  }

  /** What belongs in the job's result: consumption (if reported) and session. */
  facts(): { usage?: JobUsage; sessionId?: string } {
    return {
      ...(this.reported ? { usage: { costUsd: this.cost ?? null, inputTokens: this.input, outputTokens: this.output, cacheTokens: this.cache, cacheWriteTokens: this.cacheWrite, contextTokens: this.context } } : {}),
      ...(this.session === undefined ? {} : { sessionId: this.session }),
    };
  }
}
