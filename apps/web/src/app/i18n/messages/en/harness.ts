import type { MessageTree } from "../../types";

/** Texts of the harness area. */
export const harness = {
  editor: {
    heading: "Harness",
    intro: "The harness determines what this project's agents work with: tools, environment and checks. Every plugin can be switched on and off and configured. Changes apply to all jobs that start afterwards.",
    claudeOnly: "Claude only",
    on: "On",
    off: "Off",
    toggleLabel: "Switch {title} on or off",
    loadFailed: "The harness could not be loaded.",
    saveFailed: "The plugin could not be saved.",
  },
  categories: {
    tools: "Tools",
    run: "Flows",
    safety: "Safety and costs",
  },
  plugins: {
    scratchpad: {
      title: "Files",
      summary: "Shared file storage of the project for humans and agents (tools list_files, read_file, write_file and the \"Files\" tab).",
    },
    board: {
      title: "Board",
      summary: "Shared canvas with notes, images and comments (tools board_read, board_view, board_edit, board_create and the \"Board\" tab).",
    },
    browser: {
      title: "Browser",
      summary: "Built-in headless Chromium: open pages, click, take screenshots.",
    },
    mcpServers: {
      title: "Custom MCP servers",
      summary: "Further MCP servers for the project's agents, e.g. Sentry, a database or Figma.",
    },
    environment: {
      title: "Environment and secrets",
      summary: "Environment variables and API keys that every job sees in the runner, so tests that need keys can run.",
    },
    verify: {
      title: "Verify loop",
      summary: "Tests, lint and build run before the pull request (detected from the repository or your own command). If they are red, the agent repairs them first.",
    },
    session: {
      title: "Resume session",
      summary: "New attempts and follow-up tasks continue the predecessor's session instead of starting from zero.",
    },
    economy: {
      title: "Token saver",
      summary: "Keeps token use low: caps the command output the agent reads, compacts long conversations earlier and runs subagents on a cheaper model.",
    },
    memory: {
      title: "Project memory",
      summary: "Notes about the project that every job gets in its prompt. The coordinator maintains them.",
    },
    usage: {
      title: "Costs and tokens",
      summary: "Shows costs and tokens per job and project. Optionally with an upper limit per job.",
    },
    network: {
      title: "Network",
      summary: "The runner only reaches allowed hosts (Anthropic, OpenAI, package registries, GitHub read-only and the project's hosts). When disabled the network is open.",
    },
    sandbox: {
      title: "Sandbox",
      summary: "Limits for the runner container: CPU, memory and processes.",
    },
    limits: {
      title: "Loop protection",
      summary: "Upper limits per automatic chain (jobs, run time, costs, tokens) so that follow-up tasks, retries and conflict jobs cannot trigger each other endlessly.",
    },
  },
  form: {
    save: "Save",
    remove: "Remove",
    enabled: "Enabled",
    name: "Name",
  },
  usage: {
    limitLabel: "Upper limit per job in US dollars (empty = none)",
    limitPlaceholder: "e.g. 5",
    hint: "Applies to Claude: the job ends as soon as its costs reach the limit. Codex reports no costs; only tokens count there.",
    tokens: "{input} tokens in, {output} out",
    tokensCached: "{input} tokens in ({percent}% from cache, {written} written to cache), {output} out",
  },
  session: {
    onRetry: "New attempts continue the session of the failed job",
    onFollowUp: "Follow-up tasks in the thread continue the predecessor's session",
    maxColdTokens: "Start fresh above this many tokens once the cache has expired (empty = always resume)",
    hint: "Works for Claude and Codex, also with a model provider, but only when the follow-up uses the same agent type as its predecessor. If the session is no longer in the runner (e.g. after a new runner), the job starts fresh.",
  },
  economy: {
    maxOutputChars: "Command output the agent reads, in characters (empty = CLI default)",
    compactAtTokens: "Compact the conversation at this many tokens (empty = CLI default)",
    subagentModel: "Model for subagents (empty = no override, Claude only)",
    hint: "Longer output is saved to a file in the runner; the agent gets a preview and the path and reads more when it needs to. The subagent model applies to Claude on the host's login or the Anthropic API, not to agents on Haiku, and not to subagents that name a model of their own.",
  },
  verify: {
    command: "Own command (empty = detect from the repository)",
    commandPlaceholder: "e.g. pnpm lint && pnpm test",
    autoDetect: "Without an own command: detect the checks from the repository",
    rounds: "Repair rounds (0 to 5)",
    timeout: "Time limit in seconds",
    failIfRed: "Fail the job if the checks stay red (otherwise it is published, the warning is noted in the report and auto-merge does not merge)",
    hint: "The checks run in the runner in every repository the job changed something in. If they are red, the same agent gets the output and repairs before the pull request is created. Red checks block auto-merge, even in repositories without CI.",
    detected: "Detected: package.json scripts (typecheck, lint, test; build only without them) with pnpm, yarn, bun or npm, installing dependencies first; cargo test; go vet and go test; pytest; flutter or dart analyze and test; otherwise make check or make test. Only tools installed in the runner are used.",
  },
  limits: {
    jobs: "Jobs per chain",
    runtime: "Run time per chain in minutes",
    cost: "Costs per chain in US dollars",
    tokens: "Tokens per chain",
    empty: "empty = no limit",
    hint: "A chain starts with a job that a human started and contains everything hello-orca or the coordinator starts from it on its own: plan steps, tasks for other agents, failure analyses, new attempts, conflict jobs and approval runs. When a limit is reached, further jobs of the chain wait and the main chat asks. Continue gives the chain the limits once more; Stop cancels the waiting jobs. Run time counts only the time the agents worked; costs only as far as the CLI reports them (Claude).",
  },
  sandbox: {
    cpus: "CPU cores (empty = unlimited)",
    cpusPlaceholder: "e.g. 2",
    memory: "Memory in MB",
    memoryPlaceholder: "e.g. 4096",
    pids: "Processes (maximum)",
    pidsPlaceholder: "e.g. 512",
    hint: "Applies to this project's runner container; running runners pick up new limits immediately (docker update). The network is controlled by the \"Network\" plugin.",
  },
  network: {
    hosts: "Additional allowed hosts (one per line)",
    hint: "Hostname or *.domain (any subdomain, not the domain itself), lowercase, without https://, port and path; IP addresses are not allowed. At most {max} entries.",
    builtIn: "Built-in list ({count} hosts, always allowed)",
    info: "The runner only reaches the network through a proxy on the host, and the proxy only lets these hosts through (and only ports 80 and 443, never IP addresses or internal addresses). WebFetch, the built-in browser, npm, pip and curl therefore only reach allowed hosts; web search runs server-side at Anthropic and keeps working. If something is blocked, it appears at the end of the job output. Git and gh run outside the runner and are not affected. Changes apply from the next start of the runner. When disabled the network is open.",
  },
  memory: {
    label: "Notes about the project",
    placeholder: "Conventions, decisions, commands, pitfalls …",
    hint: "{count} of {max} characters. Every job gets this text in its prompt. The coordinator may update it with the memory_write tool; your changes here apply immediately.",
  },
  mcp: {
    command: "Command",
    args: "Arguments (one per line)",
    env: "Environment (NAME=value per line; {placeholder} inserts a project variable)",
    add: "Add MCP server",
    hint: "Stdio servers that start in the runner (e.g. via npx). Create secrets under \"Environment and secrets\" and refer to them here with {placeholder}. Fixed values in the environment count as secrets: after saving, the list no longer shows them (leave empty to keep the stored value).",
  },
  environment: {
    value: "Value",
    storedPlaceholder: "unchanged (stored)",
    secret: "Secret (never shown again after saving)",
    add: "Add variable",
    hint: "Applies to the CLI and the verify command of every job in the runner. Secret values are redacted in the job output. Names such as PATH, HOME, ORCA_*, CLAUDE_* or ANTHROPIC_* are reserved.",
  },
} as const satisfies MessageTree;
