import { z } from "zod";

// Harness as a plugin system: everything around running the agents (tools, Files, board, browser, custom MCP servers,
// environment and secrets, verify command, sessions, costs, scheduled jobs, project memory, sandbox) is a plugin that is
// switched on or off and configured per project. When assigning a job the server resolves the settings into a
// `JobHarness`; the host only knows this resolved result, not plugins.

/** The harness plugins. */
export const HarnessPluginId = z.enum(["scratchpad", "board", "browser", "usage", "session", "mcp-servers", "environment", "verify", "schedule", "memory", "sandbox", "network", "limits"]);
export type HarnessPluginId = z.infer<typeof HarnessPluginId>;

// ---------------------------------------------------------------- Konfigurationen

/** Files: no settings; the plugin switches the tools `list_files`, `read_file`, `write_file` and the "Files" tab. */
export const ScratchpadConfig = z.strictObject({});
export type ScratchpadConfig = z.infer<typeof ScratchpadConfig>;

/** Board: no settings; switches the `board_*` tools and the "Board" tab. */
export const BoardPluginConfig = z.strictObject({});
export type BoardPluginConfig = z.infer<typeof BoardPluginConfig>;

/** Browser: no settings; switches the built-in browser (Playwright MCP) of the jobs. */
export const BrowserPluginConfig = z.strictObject({});
export type BrowserPluginConfig = z.infer<typeof BrowserPluginConfig>;

/** Costs and tokens: the numbers are always recorded; only the optional upper limit is set here (Claude only, `--max-budget-usd`). */
export const UsageConfig = z.strictObject({
  maxCostUsdPerJob: z.number().min(0.01).max(1000).nullable().default(null),
});
export type UsageConfig = z.infer<typeof UsageConfig>;

/** Resume session: new attempts and follow-up tasks continue the predecessor's session (Claude only). */
export const SessionConfig = z.strictObject({
  onRetry: z.boolean().default(true),
  onFollowUp: z.boolean().default(true),
});
export type SessionConfig = z.infer<typeof SessionConfig>;

/** Name of an environment variable. */
export const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, { error: "Letters, digits and underscore only, must not start with a digit, at most 64 characters." });

/** Names a project must not set: they would interfere with logins, the runner or hello-orca itself. */
const RESERVED_ENV = /^(PATH|HOME|USER|SHELL|PWD|TZ|LANG|LC_.*|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|ORCA_.*|CLAUDE.*|ANTHROPIC_.*|OPENAI_.*|CODEX_.*|GH_TOKEN|GITHUB_TOKEN|GIT_.*|MCP_.*)$/i;

/** Whether a variable name is blocked for projects. */
export function isReservedEnvName(name: string): boolean {
  return RESERVED_ENV.test(name);
}

const ProjectEnvName = EnvName.refine((name) => !isReservedEnvName(name), { error: "This name is reserved for hello-orca and the CLIs." });

/**
 * An environment variable of the project. Secret values (`secret`) are write-only: the API never returns them
 * (`value` is then empty), an empty value on save keeps the existing one.
 */
export const EnvVariable = z.object({
  name: ProjectEnvName,
  value: z.string().max(4000),
  secret: z.boolean().default(false),
});
export type EnvVariable = z.infer<typeof EnvVariable>;

export const ENV_VARIABLES_MAX = 50;

/** Environment variables and secrets: apply to the CLI of every job in the runner. */
export const EnvironmentConfig = z.strictObject({
  variables: z
    .array(EnvVariable)
    .max(ENV_VARIABLES_MAX)
    .default([])
    .refine((variables) => new Set(variables.map((variable) => variable.name)).size === variables.length, { error: "A name appears twice." }),
});
export type EnvironmentConfig = z.infer<typeof EnvironmentConfig>;

/** Names of the built-in MCP servers; custom servers must not use them. */
export const RESERVED_MCP_NAMES: readonly string[] = ["orca", "browser"];

/** `true` if the value consists only of `${NAME}` references to variables of the "Environment" plugin (no secret in plain text). */
export function isEnvReference(value: string): boolean {
  return /^(\$\{[A-Za-z_][A-Za-z0-9_]{0,63}\})+$/.test(value);
}

/** A custom MCP server (stdio): `args` and `env` may contain `${NAME}`; the host substitutes the project's variables for it. Fixed `env` values (without a pure `${NAME}` reference) count as secrets: the API never returns them. */
export const CustomMcpServer = z.object({
  name: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,29}$/, { error: "Lowercase letters, digits, underscore and hyphen, start with a letter, at most 30 characters." })
    .refine((name) => !RESERVED_MCP_NAMES.includes(name), { error: "This name is reserved for the built-in servers." }),
  command: z.string().trim().min(1, { error: "The command is missing." }).max(300),
  args: z.array(z.string().max(500)).max(30).default([]),
  env: z.record(EnvName, z.string().max(2000)).default({}),
  enabled: z.boolean().default(true),
});
export type CustomMcpServer = z.infer<typeof CustomMcpServer>;

export const CUSTOM_MCP_SERVERS_MAX = 10;

/** Custom MCP servers per project (e.g. Sentry, database, Figma). */
export const McpServersConfig = z.strictObject({
  servers: z
    .array(CustomMcpServer)
    .max(CUSTOM_MCP_SERVERS_MAX)
    .default([])
    .refine((servers) => new Set(servers.map((server) => server.name)).size === servers.length, { error: "A name appears twice." }),
});
export type McpServersConfig = z.infer<typeof McpServersConfig>;

/** Upper limit of the repair rounds after a red check. */
export const VERIFY_MAX_REPAIR_ROUNDS = 5;

/**
 * Verify loop before the pull request: checks (tests, lint, type check, build) run in every repository with changes. If
 * they are red, the same agent gets the output and repairs, up to `maxRepairRounds` times.
 */
export const VerifyConfig = z.strictObject({
  /**
   * Shell command that runs in the worktree of every repository with changes. `null` = detect the checks from the
   * repository (package.json scripts, Cargo, Go, Python, Makefile …) if `autoDetect` is on, otherwise check nothing.
   */
  command: z.string().trim().min(1).max(500).nullable().default(null),
  /** Without a command: detect the checks from the repository. */
  autoDetect: z.boolean().default(true),
  /** How many repair rounds the agent gets on a red check (0 = none). */
  maxRepairRounds: z.number().int().min(0).max(VERIFY_MAX_REPAIR_ROUNDS).default(2),
  /** If the checks stay red after the repair rounds: fail the job (otherwise it is published, the warning is noted in the report and auto-merge does not merge). */
  failIfRed: z.boolean().default(false),
  timeoutSec: z.number().int().min(30).max(3600).default(600),
});
export type VerifyConfig = z.infer<typeof VerifyConfig>;

/** Recurrence of a scheduled job; times apply in `timezone`. `weekday`: 0 = Sunday. */
export const ScheduleRepeat = z.discriminatedUnion("every", [
  z.object({ every: z.literal("hour"), minute: z.number().int().min(0).max(59) }),
  z.object({ every: z.literal("day"), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59) }),
  z.object({ every: z.literal("week"), weekday: z.number().int().min(0).max(6), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59) }),
]);
export type ScheduleRepeat = z.infer<typeof ScheduleRepeat>;

/** Whether `zone` is a known IANA time zone name. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("de-CH", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const ScheduleEntry = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, { error: "Identifier: lowercase letters, digits, hyphen." }),
  title: z.string().trim().min(1, { error: "The title is missing." }).max(120),
  /** Task for the agent; like a message in the chat. */
  instruction: z.string().trim().min(1, { error: "The task is missing." }).max(4000),
  /** Handle of an agent or team of the project, without `@`. */
  target: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, { error: "Invalid handle." }),
  repeat: ScheduleRepeat,
  timezone: z.string().max(60).refine(isTimeZone, { error: "Unknown time zone." }).default("Europe/Zurich"),
  enabled: z.boolean().default(true),
});
export type ScheduleEntry = z.infer<typeof ScheduleEntry>;

export const SCHEDULE_ENTRIES_MAX = 10;

/** Scheduled jobs: hello-orca starts the task at the configured time as if someone had written it in the chat. */
export const ScheduleConfig = z.strictObject({
  entries: z
    .array(ScheduleEntry)
    .max(SCHEDULE_ENTRIES_MAX)
    .default([])
    .refine((entries) => new Set(entries.map((entry) => entry.id)).size === entries.length, { error: "An identifier appears twice." }),
});
export type ScheduleConfig = z.infer<typeof ScheduleConfig>;

export const MEMORY_MAX_CHARS = 8000;

/** Project memory: text that every job gets in its prompt; the coordinator maintains it with `memory_write`. */
export const MemoryConfig = z.strictObject({
  text: z.string().max(MEMORY_MAX_CHARS, { error: `At most ${String(MEMORY_MAX_CHARS)} characters.` }).default(""),
});
export type MemoryConfig = z.infer<typeof MemoryConfig>;

/** Sandbox: upper limits for a project's runner container (Docker `--cpus`, `--memory`, `--pids-limit`). */
export const SandboxLimits = z.strictObject({
  cpus: z.number().min(0.25).max(64).nullable().default(null),
  memoryMb: z.number().int().min(256).max(1_048_576).nullable().default(null),
  pidsLimit: z.number().int().min(64).max(65_536).nullable().default(null),
});
export type SandboxLimits = z.infer<typeof SandboxLimits>;

/**
 * Network: allowlist for the runners' network access. When enabled (default) the runner only reaches the hosts of the
 * built-in list (`NETWORK_DEFAULT_ALLOW`) and the project's additional hosts, through an egress proxy
 * of the host. When disabled the network is open.
 */

/** An allowed host: hostname or `*.suffix` (every subdomain, not the suffix itself), lowercase, without scheme, port, path and IP addresses. */
const NETWORK_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const NETWORK_HOST_PATTERN = new RegExp(`^(?:${NETWORK_LABEL}\\.)+[a-z][a-z0-9-]{0,62}$`);

/** Checks a host entry of the allowlist; returns the error message or `undefined` if it is valid. */
export function networkHostProblem(entry: string): string | undefined {
  if (entry.length > 253) {
    return "At most 253 characters.";
  }
  if (entry !== entry.toLowerCase()) {
    return "Lowercase letters only.";
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(entry) || entry.includes("/")) {
    return "Specify only the hostname, without scheme and path.";
  }
  if (entry.includes(":") || entry.includes("@")) {
    return "Without port, user and IP addresses.";
  }
  const name = entry.startsWith("*.") ? entry.slice(2) : entry;
  if (!NETWORK_HOST_PATTERN.test(name)) {
    return "Not a valid hostname (e.g. api.example.com or *.example.com; IP addresses are not allowed).";
  }
  if (entry.startsWith("*.") && !name.includes(".")) {
    return "A wildcard needs at least a domain and its suffix (e.g. *.example.com).";
  }
  return undefined;
}

export const NetworkHost = z.string().superRefine((entry, context) => {
  const problem = networkHostProblem(entry);
  if (problem !== undefined) {
    context.addIssue({ code: "custom", message: problem });
  }
});

export const NETWORK_ALLOW_MAX = 100;

export const NetworkConfig = z.strictObject({
  /** Additionally allowed hosts; added to the built-in list. */
  allow: z
    .array(NetworkHost)
    .max(NETWORK_ALLOW_MAX)
    .default([])
    .refine((hosts) => new Set(hosts).size === hosts.length, { error: "A host appears twice." }),
});
export type NetworkConfig = z.infer<typeof NetworkConfig>;

/**
 * Loop protection ("Limits" plugin): upper limits per automatic chain. A chain starts with a job that a human started
 * (message, follow-up, retry, reply) and contains everything hello-orca or the coordinator started from it on its own:
 * plan steps, `request_job` tasks, failure analyses, new attempts, conflict jobs and approval runs. When a limit is
 * reached, further jobs of the chain wait; a human continues (the limits apply once more) or stops the chain.
 * `null` = no limit.
 */
export const ChainLimitsConfig = z.strictObject({
  /** Jobs per chain, including the first one. */
  maxJobs: z.number().int().min(2).max(500).nullable().default(25),
  /** Run time of all jobs of the chain together (minutes the agents worked, not waiting time). */
  maxRuntimeMinutes: z.number().int().min(5).max(10_080).nullable().default(360),
  /** Costs of the chain in US dollars, as far as the CLIs report them (Claude). */
  maxCostUsd: z.number().min(0.5).max(10_000).nullable().default(null),
  /** Tokens of the chain (input and output, without cache). */
  maxTokens: z.number().int().min(10_000).max(1_000_000_000).nullable().default(null),
});
export type ChainLimitsConfig = z.infer<typeof ChainLimitsConfig>;

/**
 * Built-in allowlist: what the CLIs and typical development work need (Anthropic, OpenAI/Codex, package registries,
 * read access to GitHub). Web search runs server-side at Anthropic and needs no entry of its own.
 */
export const NETWORK_DEFAULT_ALLOW: readonly string[] = [
  // Anthropic (Claude Code), per https://code.claude.com/docs/en/network-config (as of 2026-12)
  "api.anthropic.com",
  "claude.ai",
  "claude.com",
  "platform.claude.com",
  "mcp-proxy.anthropic.com",
  "downloads.claude.ai",
  "code.claude.com",
  // OpenAI (Codex)
  "api.openai.com",
  "chatgpt.com",
  "auth.openai.com",
  // Package registries
  "registry.npmjs.org",
  "registry.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "crates.io",
  "static.crates.io",
  "index.crates.io",
  "proxy.golang.org",
  "sum.golang.org",
  "repo.maven.apache.org",
  "rubygems.org",
  // GitHub (read-only; push and `gh` run in the git sidecar)
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
];

/** Network policy of a runner as the host enforces it: open or allowlist via the egress proxy. */
export const NetworkPolicy = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("open") }),
  z.object({ mode: z.literal("allowlist"), allow: z.array(NetworkHost).max(NETWORK_ALLOW_MAX + 100) }),
]);
export type NetworkPolicy = z.infer<typeof NetworkPolicy>;

/** The effective policy: built-in list plus the project's hosts (without duplicates); disabled = open. */
export function networkPolicyOf(enabled: boolean, config: NetworkConfig): NetworkPolicy {
  return enabled ? { mode: "allowlist", allow: [...new Set([...NETWORK_DEFAULT_ALLOW, ...config.allow])] } : { mode: "open" };
}

/** Configuration schema per plugin; `z.input` is the API input, `z.output` what is stored. */
export const HARNESS_CONFIG_SCHEMAS = {
  scratchpad: ScratchpadConfig,
  board: BoardPluginConfig,
  browser: BrowserPluginConfig,
  usage: UsageConfig,
  session: SessionConfig,
  "mcp-servers": McpServersConfig,
  environment: EnvironmentConfig,
  verify: VerifyConfig,
  schedule: ScheduleConfig,
  memory: MemoryConfig,
  sandbox: SandboxLimits,
  network: NetworkConfig,
  limits: ChainLimitsConfig,
} as const satisfies Record<HarnessPluginId, z.ZodType>;

export type HarnessConfigs = { [K in HarnessPluginId]: z.output<(typeof HARNESS_CONFIG_SCHEMAS)[K]> };
export type HarnessConfigInputs = { [K in HarnessPluginId]: z.input<(typeof HARNESS_CONFIG_SCHEMAS)[K]> };

// ---------------------------------------------------------------- Catalog

export const HarnessCategory = z.enum(["tools", "run", "safety"]);
export type HarnessCategory = z.infer<typeof HarnessCategory>;

export const HARNESS_CATEGORY_LABELS: Readonly<Record<HarnessCategory, string>> = {
  tools: "Tools",
  run: "Flows",
  safety: "Safety and costs",
};

export interface HarnessPluginInfo {
  readonly id: HarnessPluginId;
  readonly title: string;
  readonly summary: string;
  readonly category: HarnessCategory;
  /** Is the plugin enabled without a stored setting? Built-in functions stay enabled so existing projects do not change. */
  readonly defaultEnabled: boolean;
  /** Which CLIs support the plugin (hint in the editor). */
  readonly clis: "all" | "claude";
}

/** All plugins in the order of the editor. */
export const HARNESS_PLUGINS: readonly HarnessPluginInfo[] = [
  { id: "scratchpad", title: "Files", summary: "Shared file storage of the project for humans and agents (tools list_files, read_file, write_file and the \"Files\" tab).", category: "tools", defaultEnabled: true, clis: "all" },
  { id: "board", title: "Board", summary: "Shared canvas with notes, images and comments (tools board_read, board_view, board_edit and the \"Board\" tab).", category: "tools", defaultEnabled: true, clis: "all" },
  { id: "browser", title: "Browser", summary: "Built-in headless Chromium: open pages, click, take screenshots.", category: "tools", defaultEnabled: true, clis: "all" },
  { id: "mcp-servers", title: "Custom MCP servers", summary: "Further MCP servers for the project's agents, e.g. Sentry, a database or Figma.", category: "tools", defaultEnabled: false, clis: "all" },
  { id: "environment", title: "Environment and secrets", summary: "Environment variables and API keys that every job sees in the runner, so tests that need keys can run.", category: "run", defaultEnabled: false, clis: "all" },
  { id: "verify", title: "Verify loop", summary: "Tests, lint and build run before the pull request (detected from the repository or your own command). If they are red, the agent repairs them first.", category: "run", defaultEnabled: true, clis: "all" },
  { id: "session", title: "Resume session", summary: "New attempts and follow-up tasks continue the predecessor's session instead of starting from zero.", category: "run", defaultEnabled: true, clis: "claude" },
  { id: "schedule", title: "Scheduled jobs", summary: "Tasks that hello-orca starts regularly, e.g. a nightly test run.", category: "run", defaultEnabled: false, clis: "all" },
  { id: "memory", title: "Project memory", summary: "Notes about the project that every job gets in its prompt. The coordinator maintains them.", category: "run", defaultEnabled: false, clis: "all" },
  { id: "usage", title: "Costs and tokens", summary: "Shows costs and tokens per job and project. Optionally with an upper limit per job.", category: "safety", defaultEnabled: true, clis: "all" },
  { id: "network", title: "Network", summary: "The runner only reaches allowed hosts (Anthropic, OpenAI, package registries, GitHub read-only and the project's hosts). When disabled the network is open.", category: "safety", defaultEnabled: true, clis: "all" },
  { id: "limits", title: "Loop protection", summary: "Upper limits per automatic chain (jobs, run time, costs, tokens) so that follow-up tasks, retries and conflict jobs cannot trigger each other endlessly.", category: "safety", defaultEnabled: true, clis: "all" },
  { id: "sandbox", title: "Sandbox", summary: "Limits for the runner container: CPU, memory and processes.", category: "safety", defaultEnabled: false, clis: "all" },
];

export function harnessPluginInfo(id: HarnessPluginId): HarnessPluginInfo {
  const info = HARNESS_PLUGINS.find((plugin) => plugin.id === id);
  if (info === undefined) {
    throw new Error(`Unbekanntes Plugin ${id}`);
  }
  return info;
}

// ---------------------------------------------------------------- API

/** State of a project's plugin; `config` is typed per plugin. */
export const HarnessPluginState = z.discriminatedUnion("id", [
  z.object({ id: z.literal("scratchpad"), enabled: z.boolean(), config: ScratchpadConfig }),
  z.object({ id: z.literal("board"), enabled: z.boolean(), config: BoardPluginConfig }),
  z.object({ id: z.literal("browser"), enabled: z.boolean(), config: BrowserPluginConfig }),
  z.object({ id: z.literal("usage"), enabled: z.boolean(), config: UsageConfig }),
  z.object({ id: z.literal("session"), enabled: z.boolean(), config: SessionConfig }),
  z.object({ id: z.literal("mcp-servers"), enabled: z.boolean(), config: McpServersConfig }),
  z.object({ id: z.literal("environment"), enabled: z.boolean(), config: EnvironmentConfig }),
  z.object({ id: z.literal("verify"), enabled: z.boolean(), config: VerifyConfig }),
  z.object({ id: z.literal("schedule"), enabled: z.boolean(), config: ScheduleConfig }),
  z.object({ id: z.literal("memory"), enabled: z.boolean(), config: MemoryConfig }),
  z.object({ id: z.literal("sandbox"), enabled: z.boolean(), config: SandboxLimits }),
  z.object({ id: z.literal("network"), enabled: z.boolean(), config: NetworkConfig }),
  z.object({ id: z.literal("limits"), enabled: z.boolean(), config: ChainLimitsConfig }),
]);
export type HarnessPluginState = z.infer<typeof HarnessPluginState>;

/** All plugins of a project; exactly one entry for every plugin in the catalog. */
export const HarnessResponse = z.object({
  plugins: z.array(HarnessPluginState),
  /** The enabled plugins, for the web UI (e.g. the "Files" tab). */
  enabled: z.array(HarnessPluginId),
});
export type HarnessResponse = z.infer<typeof HarnessResponse>;

/** Change to a plugin: `enabled` and/or `config`. The configuration is checked against the plugin's schema. */
export const UpdateHarnessPluginRequest = z.object({
  enabled: z.boolean().optional(),
  config: z.unknown().optional(),
});
export type UpdateHarnessPluginRequest = z.infer<typeof UpdateHarnessPluginRequest>;

/** Checks switch and configuration of a plugin together; returns the typed state or the error message. */
export function parseHarnessState(id: HarnessPluginId, enabled: boolean, config: unknown): { ok: true; state: HarnessPluginState } | { ok: false; error: string } {
  const parsed = HarnessPluginState.safeParse({ id, enabled, config });
  if (!parsed.success) {
    const issue = parsed.error.issues.find((entry) => entry.path[0] === "config") ?? parsed.error.issues[0];
    const path = issue === undefined ? [] : issue.path.slice(1);
    const where = path.length === 0 ? "" : ` (${path.join(".")})`;
    return { ok: false, error: `${issue?.message ?? "Invalid input."}${where}` };
  }
  return { ok: true, state: parsed.data };
}

// ---------------------------------------------------------------- Resolved for the host

/** A custom MCP server as the host starts it. */
export const JobMcpServer = z.object({
  name: z.string(),
  command: z.string(),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()),
});
export type JobMcpServer = z.infer<typeof JobMcpServer>;

/** An environment variable for the job; `secret` marks values the host redacts from the output. */
export const JobEnvVariable = z.object({ name: z.string(), value: z.string(), secret: z.boolean() });
export type JobEnvVariable = z.infer<typeof JobEnvVariable>;

/**
 * The resolved harness of a job: what the host sets up in the runner. If the field is missing in `assignJob`, the
 * built-in functions (Files, board, browser) count as enabled and nothing else.
 */
export const JobHarness = z.object({
  scratchpad: z.boolean(),
  board: z.boolean(),
  browser: z.boolean(),
  mcpServers: z.array(JobMcpServer).max(CUSTOM_MCP_SERVERS_MAX),
  env: z.array(JobEnvVariable).max(ENV_VARIABLES_MAX),
  verify: z
    .object({
      /** `null`: the host detects the checks per repository. */
      command: z.string().nullable(),
      maxRepairRounds: z.number().int().min(0).max(VERIFY_MAX_REPAIR_ROUNDS),
      failIfRed: z.boolean(),
      timeoutSec: z.number().int().min(30).max(3600),
    })
    .optional(),
  /** Session of the predecessor that the CLI resumes (Claude only). */
  resumeSessionId: z.string().min(1).max(200).optional(),
  /** Upper limit of this job's costs in US dollars (Claude only). */
  maxCostUsd: z.number().min(0.01).optional(),
  /** The "Project memory" plugin is on (the coordinator then gets the `memory_write` tool). */
  memoryEnabled: z.boolean().optional(),
  /** Project memory for the prompt; absent if it is empty. */
  memory: z.string().max(MEMORY_MAX_CHARS).optional(),
});
export type JobHarness = z.infer<typeof JobHarness>;

/** Harness without plugins: built-in functions on, nothing else. */
export const DEFAULT_JOB_HARNESS: JobHarness = { scratchpad: true, board: true, browser: true, mcpServers: [], env: [] };

/** Usage of the CLI in a job: tokens and, as far as the CLI reports it, the costs in US dollars. */
export const JobUsage = z.object({
  costUsd: z.number().min(0).nullable(),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  cacheTokens: z.number().int().min(0),
});
export type JobUsage = z.infer<typeof JobUsage>;

/** Limits for the runner container; `null`/missing = unlimited. */
export const RunnerLimits = z.object({
  cpus: z.number().min(0.25).max(64).optional(),
  memoryMb: z.number().int().min(256).optional(),
  pidsLimit: z.number().int().min(64).optional(),
});
export type RunnerLimits = z.infer<typeof RunnerLimits>;

/** Replaces `${NAME}` in `text` with the variable's value; unknown names stay empty. */
export function expandVariableRefs(text: string, variables: ReadonlyMap<string, string>): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => variables.get(name) ?? "");
}

/** Input of `memory_write` (coordinator only, "Project memory" plugin): replaces the whole text. */
export const MemoryWriteInput = z.object({
  text: z.string().max(MEMORY_MAX_CHARS, { error: `At most ${String(MEMORY_MAX_CHARS)} characters.` }),
});
export type MemoryWriteInput = z.infer<typeof MemoryWriteInput>;

export const MemoryWriteResult = z.object({ tool: z.literal("memory_write"), chars: z.number().int().min(0) });
export type MemoryWriteResult = z.infer<typeof MemoryWriteResult>;
