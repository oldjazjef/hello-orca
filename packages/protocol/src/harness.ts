import { z } from "zod";

// Harness als Plugin-System: Alles rund um das Ausführen der Agents (Werkzeuge, Ablage, Board, Browser, eigene MCP-Server,
// Umgebung und Geheimnisse, Prüfbefehl, Sitzungen, Kosten, geplante Jobs, Projektgedächtnis, Sandbox) ist ein Plugin, das
// je Projekt ein- und ausgeschaltet und konfiguriert wird. Der Server löst die Einstellungen beim Zuweisen eines Jobs zu
// einem `JobHarness` auf; der Host kennt nur dieses aufgelöste Ergebnis, keine Plugins.

/** Die Plugins des Harness. */
export const HarnessPluginId = z.enum(["scratchpad", "board", "browser", "usage", "session", "mcp-servers", "environment", "verify", "schedule", "memory", "sandbox", "network"]);
export type HarnessPluginId = z.infer<typeof HarnessPluginId>;

// ---------------------------------------------------------------- Konfigurationen

/** Ablage: ohne Einstellungen; das Plugin schaltet die Werkzeuge `list_files`, `read_file`, `write_file` und den Reiter «Ablage». */
export const ScratchpadConfig = z.strictObject({});
export type ScratchpadConfig = z.infer<typeof ScratchpadConfig>;

/** Board: ohne Einstellungen; schaltet die Werkzeuge `board_*` und den Reiter «Board». */
export const BoardPluginConfig = z.strictObject({});
export type BoardPluginConfig = z.infer<typeof BoardPluginConfig>;

/** Browser: ohne Einstellungen; schaltet den eingebauten Browser (Playwright MCP) der Jobs. */
export const BrowserPluginConfig = z.strictObject({});
export type BrowserPluginConfig = z.infer<typeof BrowserPluginConfig>;

/** Kosten und Tokens: Die Zahlen werden immer erfasst; hier steht nur die optionale Obergrenze (nur Claude, `--max-budget-usd`). */
export const UsageConfig = z.strictObject({
  maxCostUsdPerJob: z.number().min(0.01).max(1000).nullable().default(null),
});
export type UsageConfig = z.infer<typeof UsageConfig>;

/** Sitzung fortsetzen: Neue Versuche und Folgeaufträge knüpfen an die Sitzung des Vorgängers an (nur Claude). */
export const SessionConfig = z.strictObject({
  onRetry: z.boolean().default(true),
  onFollowUp: z.boolean().default(true),
});
export type SessionConfig = z.infer<typeof SessionConfig>;

/** Name einer Umgebungsvariablen. */
export const EnvName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, { error: "Nur Buchstaben, Ziffern und Unterstrich, nicht mit einer Ziffer beginnen, höchstens 64 Zeichen." });

/** Namen, die ein Projekt nicht setzen darf: Sie würden Logins, den Runner oder hello-orca selbst stören. */
const RESERVED_ENV = /^(PATH|HOME|USER|SHELL|PWD|TZ|LANG|LC_.*|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|ORCA_.*|CLAUDE.*|ANTHROPIC_.*|OPENAI_.*|CODEX_.*|GH_TOKEN|GITHUB_TOKEN|GIT_.*|MCP_.*)$/i;

/** Ob ein Variablenname für Projekte gesperrt ist. */
export function isReservedEnvName(name: string): boolean {
  return RESERVED_ENV.test(name);
}

const ProjectEnvName = EnvName.refine((name) => !isReservedEnvName(name), { error: "Dieser Name ist für hello-orca und die CLIs reserviert." });

/**
 * Eine Umgebungsvariable des Projekts. Geheime Werte (`secret`) sind schreibgeschützt: Die API liefert sie nie zurück
 * (`value` ist dann leer), ein leerer Wert beim Speichern behält den vorhandenen.
 */
export const EnvVariable = z.object({
  name: ProjectEnvName,
  value: z.string().max(4000),
  secret: z.boolean().default(false),
});
export type EnvVariable = z.infer<typeof EnvVariable>;

export const ENV_VARIABLES_MAX = 50;

/** Umgebungsvariablen und Geheimnisse: gelten für die CLI jedes Jobs im Runner. */
export const EnvironmentConfig = z.strictObject({
  variables: z
    .array(EnvVariable)
    .max(ENV_VARIABLES_MAX)
    .default([])
    .refine((variables) => new Set(variables.map((variable) => variable.name)).size === variables.length, { error: "Ein Name kommt doppelt vor." }),
});
export type EnvironmentConfig = z.infer<typeof EnvironmentConfig>;

/** Namen der eingebauten MCP-Server; eigene Server dürfen sie nicht verwenden. */
export const RESERVED_MCP_NAMES: readonly string[] = ["orca", "browser"];

/** `true`, wenn der Wert nur aus `${NAME}`-Verweisen auf Variablen des Plugins «Umgebung» besteht (kein Geheimnis im Klartext). */
export function isEnvReference(value: string): boolean {
  return /^(\$\{[A-Za-z_][A-Za-z0-9_]{0,63}\})+$/.test(value);
}

/** Ein eigener MCP-Server (stdio): `args` und `env` dürfen `${NAME}` enthalten; der Host setzt dafür die Variablen des Projekts ein. Feste `env`-Werte (ohne reinen `${NAME}`-Verweis) gelten als Geheimnis: Die API gibt sie nie zurück. */
export const CustomMcpServer = z.object({
  name: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,29}$/, { error: "Kleinbuchstaben, Ziffern, Unterstrich und Bindestrich, mit einem Buchstaben beginnen, höchstens 30 Zeichen." })
    .refine((name) => !RESERVED_MCP_NAMES.includes(name), { error: "Dieser Name ist für die eingebauten Server reserviert." }),
  command: z.string().trim().min(1, { error: "Der Befehl fehlt." }).max(300),
  args: z.array(z.string().max(500)).max(30).default([]),
  env: z.record(EnvName, z.string().max(2000)).default({}),
  enabled: z.boolean().default(true),
});
export type CustomMcpServer = z.infer<typeof CustomMcpServer>;

export const CUSTOM_MCP_SERVERS_MAX = 10;

/** Eigene MCP-Server je Projekt (z. B. Sentry, Datenbank, Figma). */
export const McpServersConfig = z.strictObject({
  servers: z
    .array(CustomMcpServer)
    .max(CUSTOM_MCP_SERVERS_MAX)
    .default([])
    .refine((servers) => new Set(servers.map((server) => server.name)).size === servers.length, { error: "Ein Name kommt doppelt vor." }),
});
export type McpServersConfig = z.infer<typeof McpServersConfig>;

/** Prüfbefehl vor dem Pull Request: Ist er rot, bekommt der Agent Gelegenheit zu reparieren. */
export const VerifyConfig = z.strictObject({
  /** Shell-Befehl, der im Worktree jedes Repositories mit Änderungen läuft; `null` = nichts prüfen. */
  command: z.string().trim().min(1).max(500).nullable().default(null),
  /** Wie viele Reparaturrunden der Agent bei einem roten Befehl bekommt (0 = keine). */
  maxRepairRounds: z.number().int().min(0).max(3).default(1),
  /** Bleibt der Befehl nach den Reparaturrunden rot: Job fehlschlagen lassen (sonst wird veröffentlicht und die Warnung im Bericht vermerkt). */
  failIfRed: z.boolean().default(false),
  timeoutSec: z.number().int().min(30).max(3600).default(600),
});
export type VerifyConfig = z.infer<typeof VerifyConfig>;

/** Wiederholung eines geplanten Jobs; Zeiten gelten in `timezone`. `weekday`: 0 = Sonntag. */
export const ScheduleRepeat = z.discriminatedUnion("every", [
  z.object({ every: z.literal("hour"), minute: z.number().int().min(0).max(59) }),
  z.object({ every: z.literal("day"), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59) }),
  z.object({ every: z.literal("week"), weekday: z.number().int().min(0).max(6), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59) }),
]);
export type ScheduleRepeat = z.infer<typeof ScheduleRepeat>;

/** Ob `zone` ein bekannter IANA-Zeitzonenname ist. */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("de-CH", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const ScheduleEntry = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, { error: "Kennung: Kleinbuchstaben, Ziffern, Bindestrich." }),
  title: z.string().trim().min(1, { error: "Der Titel fehlt." }).max(120),
  /** Auftrag an den Agent; wie eine Nachricht im Chat. */
  instruction: z.string().trim().min(1, { error: "Der Auftrag fehlt." }).max(4000),
  /** Handle eines Agents oder Teams des Projekts, ohne `@`. */
  target: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, { error: "Ungültiges Handle." }),
  repeat: ScheduleRepeat,
  timezone: z.string().max(60).refine(isTimeZone, { error: "Unbekannte Zeitzone." }).default("Europe/Zurich"),
  enabled: z.boolean().default(true),
});
export type ScheduleEntry = z.infer<typeof ScheduleEntry>;

export const SCHEDULE_ENTRIES_MAX = 10;

/** Geplante Jobs: hello-orca startet den Auftrag zur eingestellten Zeit, als hätte ihn jemand im Chat geschrieben. */
export const ScheduleConfig = z.strictObject({
  entries: z
    .array(ScheduleEntry)
    .max(SCHEDULE_ENTRIES_MAX)
    .default([])
    .refine((entries) => new Set(entries.map((entry) => entry.id)).size === entries.length, { error: "Eine Kennung kommt doppelt vor." }),
});
export type ScheduleConfig = z.infer<typeof ScheduleConfig>;

export const MEMORY_MAX_CHARS = 8000;

/** Projektgedächtnis: Text, den jeder Job im Prompt bekommt; der Koordinator pflegt ihn mit `memory_write`. */
export const MemoryConfig = z.strictObject({
  text: z.string().max(MEMORY_MAX_CHARS, { error: `Höchstens ${String(MEMORY_MAX_CHARS)} Zeichen.` }).default(""),
});
export type MemoryConfig = z.infer<typeof MemoryConfig>;

/** Sandbox: Obergrenzen für den Runner-Container eines Projekts (Docker `--cpus`, `--memory`, `--pids-limit`). */
export const SandboxLimits = z.strictObject({
  cpus: z.number().min(0.25).max(64).nullable().default(null),
  memoryMb: z.number().int().min(256).max(1_048_576).nullable().default(null),
  pidsLimit: z.number().int().min(64).max(65_536).nullable().default(null),
});
export type SandboxLimits = z.infer<typeof SandboxLimits>;

/**
 * Netzwerk: Allowlist für den Netzwerkzugang der Runner. Eingeschaltet (Vorgabe) erreicht der Runner nur die Hosts der
 * eingebauten Liste (`NETWORK_DEFAULT_ALLOW`) und die zusätzlichen Hosts des Projekts, und zwar über einen Egress-Proxy
 * des Hosts. Ausgeschaltet ist das Netzwerk offen.
 */

/** Ein erlaubter Host: Hostname oder `*.suffix` (jede Subdomain, nicht der Suffix selbst), klein geschrieben, ohne Schema, Port, Pfad und IP-Adressen. */
const NETWORK_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const NETWORK_HOST_PATTERN = new RegExp(`^(?:${NETWORK_LABEL}\\.)+[a-z][a-z0-9-]{0,62}$`);

/** Prüft einen Host-Eintrag der Allowlist; liefert die Fehlermeldung oder `undefined`, wenn er gültig ist. */
export function networkHostProblem(entry: string): string | undefined {
  if (entry.length > 253) {
    return "Höchstens 253 Zeichen.";
  }
  if (entry !== entry.toLowerCase()) {
    return "Nur Kleinbuchstaben.";
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(entry) || entry.includes("/")) {
    return "Nur den Hostnamen angeben, ohne Schema und Pfad.";
  }
  if (entry.includes(":") || entry.includes("@")) {
    return "Ohne Port, Benutzer und IP-Adressen.";
  }
  const name = entry.startsWith("*.") ? entry.slice(2) : entry;
  if (!NETWORK_HOST_PATTERN.test(name)) {
    return "Kein gültiger Hostname (z. B. api.example.com oder *.example.com; IP-Adressen sind nicht erlaubt).";
  }
  if (entry.startsWith("*.") && !name.includes(".")) {
    return "Ein Platzhalter braucht mindestens eine Domain und ihre Endung (z. B. *.example.com).";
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
  /** Zusätzlich erlaubte Hosts; zur eingebauten Liste hinzu. */
  allow: z
    .array(NetworkHost)
    .max(NETWORK_ALLOW_MAX)
    .default([])
    .refine((hosts) => new Set(hosts).size === hosts.length, { error: "Ein Host kommt doppelt vor." }),
});
export type NetworkConfig = z.infer<typeof NetworkConfig>;

/**
 * Eingebaute Allowlist: Was die CLIs und die übliche Entwicklungsarbeit brauchen (Anthropic, OpenAI/Codex, Paketquellen,
 * lesender Zugriff auf GitHub). Die Websuche läuft serverseitig bei Anthropic und braucht keinen eigenen Eintrag.
 */
export const NETWORK_DEFAULT_ALLOW: readonly string[] = [
  // Anthropic (Claude Code), laut https://code.claude.com/docs/en/network-config (Stand 2026-12)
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
  // Paketquellen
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
  // GitHub (lesend; Push und `gh` laufen im Git-Sidecar)
  "github.com",
  "api.github.com",
  "codeload.github.com",
  "raw.githubusercontent.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
];

/** Netzwerkrichtlinie eines Runners, wie der Host sie durchsetzt: offen oder Allowlist über den Egress-Proxy. */
export const NetworkPolicy = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("open") }),
  z.object({ mode: z.literal("allowlist"), allow: z.array(NetworkHost).max(NETWORK_ALLOW_MAX + 100) }),
]);
export type NetworkPolicy = z.infer<typeof NetworkPolicy>;

/** Die wirksame Richtlinie: eingebaute Liste plus Hosts des Projekts (ohne Doppelte); ausgeschaltet = offen. */
export function networkPolicyOf(enabled: boolean, config: NetworkConfig): NetworkPolicy {
  return enabled ? { mode: "allowlist", allow: [...new Set([...NETWORK_DEFAULT_ALLOW, ...config.allow])] } : { mode: "open" };
}

/** Konfigurationsschema je Plugin; `z.input` ist die Eingabe der API, `z.output` das Gespeicherte. */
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
} as const satisfies Record<HarnessPluginId, z.ZodType>;

export type HarnessConfigs = { [K in HarnessPluginId]: z.output<(typeof HARNESS_CONFIG_SCHEMAS)[K]> };
export type HarnessConfigInputs = { [K in HarnessPluginId]: z.input<(typeof HARNESS_CONFIG_SCHEMAS)[K]> };

// ---------------------------------------------------------------- Katalog

export const HarnessCategory = z.enum(["tools", "run", "safety"]);
export type HarnessCategory = z.infer<typeof HarnessCategory>;

export const HARNESS_CATEGORY_LABELS: Readonly<Record<HarnessCategory, string>> = {
  tools: "Werkzeuge",
  run: "Ablauf",
  safety: "Sicherheit und Kosten",
};

export interface HarnessPluginInfo {
  readonly id: HarnessPluginId;
  readonly title: string;
  readonly summary: string;
  readonly category: HarnessCategory;
  /** Ist das Plugin ohne gespeicherte Einstellung eingeschaltet? Die eingebauten Funktionen bleiben es, damit sich bestehende Projekte nicht ändern. */
  readonly defaultEnabled: boolean;
  /** Welche CLIs das Plugin unterstützen (Hinweis im Editor). */
  readonly clis: "all" | "claude";
}

/** Alle Plugins in der Reihenfolge des Editors. */
export const HARNESS_PLUGINS: readonly HarnessPluginInfo[] = [
  { id: "scratchpad", title: "Ablage", summary: "Gemeinsamer Dateispeicher des Projekts für Menschen und Agents (Werkzeuge list_files, read_file, write_file und Reiter «Ablage»).", category: "tools", defaultEnabled: true, clis: "all" },
  { id: "board", title: "Board", summary: "Gemeinsame Zeichenfläche mit Notizen, Bildern und Kommentaren (Werkzeuge board_read, board_view, board_edit und Reiter «Board»).", category: "tools", defaultEnabled: true, clis: "all" },
  { id: "browser", title: "Browser", summary: "Eingebauter Chromium ohne Bildschirm: Seiten öffnen, klicken, Screenshots machen.", category: "tools", defaultEnabled: true, clis: "all" },
  { id: "mcp-servers", title: "Eigene MCP-Server", summary: "Weitere MCP-Server für die Agents des Projekts, z. B. Sentry, eine Datenbank oder Figma.", category: "tools", defaultEnabled: false, clis: "all" },
  { id: "environment", title: "Umgebung und Geheimnisse", summary: "Umgebungsvariablen und API-Schlüssel, die jeder Job im Runner sieht, damit Tests mit Schlüsseln laufen.", category: "run", defaultEnabled: false, clis: "all" },
  { id: "verify", title: "Prüfbefehl", summary: "Ein Befehl (z. B. pnpm test) läuft vor dem Pull Request. Ist er rot, repariert der Agent zuerst.", category: "run", defaultEnabled: false, clis: "all" },
  { id: "session", title: "Sitzung fortsetzen", summary: "Neue Versuche und Folgeaufträge setzen die Sitzung des Vorgängers fort, statt bei null zu starten.", category: "run", defaultEnabled: true, clis: "claude" },
  { id: "schedule", title: "Geplante Jobs", summary: "Aufträge, die hello-orca regelmässig startet, z. B. ein nächtlicher Testlauf.", category: "run", defaultEnabled: false, clis: "all" },
  { id: "memory", title: "Projektgedächtnis", summary: "Notizen zum Projekt, die jeder Job im Prompt bekommt. Der Koordinator pflegt sie.", category: "run", defaultEnabled: false, clis: "all" },
  { id: "usage", title: "Kosten und Tokens", summary: "Zeigt Kosten und Tokens je Job und Projekt. Optional mit Obergrenze je Job.", category: "safety", defaultEnabled: true, clis: "all" },
  { id: "network", title: "Netzwerk", summary: "Der Runner erreicht nur erlaubte Hosts (Anthropic, OpenAI, Paketquellen, GitHub lesend und die Hosts des Projekts). Ausgeschaltet ist das Netzwerk offen.", category: "safety", defaultEnabled: true, clis: "all" },
  { id: "sandbox", title: "Sandbox", summary: "Grenzen für den Runner-Container: CPU, Arbeitsspeicher und Prozesse.", category: "safety", defaultEnabled: false, clis: "all" },
];

export function harnessPluginInfo(id: HarnessPluginId): HarnessPluginInfo {
  const info = HARNESS_PLUGINS.find((plugin) => plugin.id === id);
  if (info === undefined) {
    throw new Error(`Unbekanntes Plugin ${id}`);
  }
  return info;
}

// ---------------------------------------------------------------- API

/** Der Stand eines Plugins eines Projekts; `config` ist je Plugin getypt. */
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
]);
export type HarnessPluginState = z.infer<typeof HarnessPluginState>;

/** Alle Plugins eines Projekts; für jedes Plugin des Katalogs genau ein Eintrag. */
export const HarnessResponse = z.object({
  plugins: z.array(HarnessPluginState),
  /** Die eingeschalteten Plugins, für die Weboberfläche (z. B. Reiter «Ablage»). */
  enabled: z.array(HarnessPluginId),
});
export type HarnessResponse = z.infer<typeof HarnessResponse>;

/** Änderung eines Plugins: `enabled` und/oder `config`. Die Konfiguration wird mit dem Schema des Plugins geprüft. */
export const UpdateHarnessPluginRequest = z.object({
  enabled: z.boolean().optional(),
  config: z.unknown().optional(),
});
export type UpdateHarnessPluginRequest = z.infer<typeof UpdateHarnessPluginRequest>;

/** Prüft Schalter und Konfiguration eines Plugins gemeinsam; liefert den getypten Stand oder die Fehlermeldung. */
export function parseHarnessState(id: HarnessPluginId, enabled: boolean, config: unknown): { ok: true; state: HarnessPluginState } | { ok: false; error: string } {
  const parsed = HarnessPluginState.safeParse({ id, enabled, config });
  if (!parsed.success) {
    const issue = parsed.error.issues.find((entry) => entry.path[0] === "config") ?? parsed.error.issues[0];
    const path = issue === undefined ? [] : issue.path.slice(1);
    const where = path.length === 0 ? "" : ` (${path.join(".")})`;
    return { ok: false, error: `${issue?.message ?? "Ungültige Eingabe."}${where}` };
  }
  return { ok: true, state: parsed.data };
}

// ---------------------------------------------------------------- Aufgelöst für den Host

/** Ein eigener MCP-Server, wie ihn der Host startet. */
export const JobMcpServer = z.object({
  name: z.string(),
  command: z.string(),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()),
});
export type JobMcpServer = z.infer<typeof JobMcpServer>;

/** Eine Umgebungsvariable für den Job; `secret` markiert Werte, die der Host aus der Ausgabe schwärzt. */
export const JobEnvVariable = z.object({ name: z.string(), value: z.string(), secret: z.boolean() });
export type JobEnvVariable = z.infer<typeof JobEnvVariable>;

/**
 * Der aufgelöste Harness eines Jobs: Was der Host im Runner einrichtet. Fehlt das Feld in `assignJob`, gelten die
 * eingebauten Funktionen (Ablage, Board, Browser) als eingeschaltet und sonst nichts.
 */
export const JobHarness = z.object({
  scratchpad: z.boolean(),
  board: z.boolean(),
  browser: z.boolean(),
  mcpServers: z.array(JobMcpServer).max(CUSTOM_MCP_SERVERS_MAX),
  env: z.array(JobEnvVariable).max(ENV_VARIABLES_MAX),
  verify: z
    .object({ command: z.string(), maxRepairRounds: z.number().int().min(0).max(3), failIfRed: z.boolean(), timeoutSec: z.number().int().min(30).max(3600) })
    .optional(),
  /** Sitzung des Vorgängers, die die CLI fortsetzt (nur Claude). */
  resumeSessionId: z.string().min(1).max(200).optional(),
  /** Obergrenze der Kosten dieses Jobs in US-Dollar (nur Claude). */
  maxCostUsd: z.number().min(0.01).optional(),
  /** Das Plugin «Projektgedächtnis» ist an (der Koordinator bekommt dann das Werkzeug `memory_write`). */
  memoryEnabled: z.boolean().optional(),
  /** Projektgedächtnis für den Prompt; fehlt, wenn es leer ist. */
  memory: z.string().max(MEMORY_MAX_CHARS).optional(),
});
export type JobHarness = z.infer<typeof JobHarness>;

/** Harness ohne Plugins: die eingebauten Funktionen an, sonst nichts. */
export const DEFAULT_JOB_HARNESS: JobHarness = { scratchpad: true, board: true, browser: true, mcpServers: [], env: [] };

/** Nutzung der CLI in einem Job: Tokens und, soweit die CLI es meldet, die Kosten in US-Dollar. */
export const JobUsage = z.object({
  costUsd: z.number().min(0).nullable(),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  cacheTokens: z.number().int().min(0),
});
export type JobUsage = z.infer<typeof JobUsage>;

/** Grenzen für den Runner-Container; `null`/fehlend = unbegrenzt. */
export const RunnerLimits = z.object({
  cpus: z.number().min(0.25).max(64).optional(),
  memoryMb: z.number().int().min(256).optional(),
  pidsLimit: z.number().int().min(64).optional(),
});
export type RunnerLimits = z.infer<typeof RunnerLimits>;

/** Setzt `${NAME}` in `text` durch den Wert der Variable; unbekannte Namen bleiben leer. */
export function expandVariableRefs(text: string, variables: ReadonlyMap<string, string>): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => variables.get(name) ?? "");
}

/** Eingabe von `memory_write` (nur Koordinator, Plugin «Projektgedächtnis»): ersetzt den ganzen Text. */
export const MemoryWriteInput = z.object({
  text: z.string().max(MEMORY_MAX_CHARS, { error: `Höchstens ${String(MEMORY_MAX_CHARS)} Zeichen.` }),
});
export type MemoryWriteInput = z.infer<typeof MemoryWriteInput>;

export const MemoryWriteResult = z.object({ tool: z.literal("memory_write"), chars: z.number().int().min(0) });
export type MemoryWriteResult = z.infer<typeof MemoryWriteResult>;
