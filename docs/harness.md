# Harness and plugins

The harness is everything hello-orca puts around the agent: tools in the runner, environment, checks, limits. It is made up of plugins. They are switched on and off and configured per project under **Settings → Harness** (owners and admins only). Without a saved setting, the plugin's default applies. The server resolves the plugins into a `JobHarness` when a job starts; the host knows only that, not the plugins.

| Plugin | Default | Effect |
| --- | --- | --- |
| Files (`scratchpad`) | on | "Files" tab with References, MCP tools `list_files`, `read_file`, `write_file`, `list_references`, `read_reference`. Off: tab gone, tools gone, access via the host is rejected with 403. The data is preserved. |
| Board (`board`) | on | "Board" tab, tools `board_*`. Behaves like Files. |
| Runner browser (`browser`) | on | Playwright MCP in the runner. |
| Custom MCP servers (`mcp-servers`) | off | Additional MCP servers per project; `${NAME}` is replaced by project variables. |
| Variables and secrets (`environment`) | off | Environment variables for all jobs. Secrets are write-only in the UI; the host masks them in the output. |
| Check command (`verify`) | off | Runs before the PR in every changed repository. On red, up to N repair rounds; after that the job fails or the PR carries a warning. |
| Resume session (`session`) | on | Follow-up questions and retries resume the Claude session. |
| Project memory (`memory`) | off | Notes that go into every prompt; the Coordinator maintains them with `memory_write`. |
| Usage and costs (`usage`) | on | Tokens and costs per job in the thread; optionally a cap per job (Claude). |
| Network (`network`) | on | Allowlist for the runners' network access: built-in list (Anthropic, OpenAI, package sources, GitHub read-only) plus custom hosts (`api.example.com` or `*.example.com`). Enforced by the host via an internal Docker network and an egress proxy; WebFetch and browser reach only allowed hosts, web search (server-side at Anthropic) keeps working. Blocked hosts are listed at the end of the job output. Applies from the runner's next start. Off: open network. |
| Sandbox limits (`sandbox`) | off | CPU, memory, processes per runner; also apply to running runners. |

Recurring jobs used to be the plugin "Scheduled jobs"; they are now schedules of their own under **Settings → Schedules** (see [schedules.md](schedules.md)). Existing entries were moved there by the migration.

## Limits and open points

- **Secrets are encrypted in the database with AES-256-GCM.** The key is supplied by `ORCA_SECRET_KEY` (32 bytes, base64, e.g. `openssl rand -base64 32`); if omitted, the server creates `secret.key` in the data folder. The key belongs in the same backup as the database: without it, the secrets are unreadable. Old plaintext values are encrypted on start. On the host and in the runner, the values still exist in plaintext (environment variables); in the output they are masked.
- **Resume session applies only to Claude.** Codex always starts fresh. If the session file is missing on the host, the job also starts fresh.
- **The sandbox does not limit network access;** the "Network" plugin handles that. Its allowlist does not protect against exfiltration to allowed hosts (e.g. Anthropic, GitHub, or an approved host), and the tunnel is not decrypted.
- **Only Claude reports costs.** Codex provides tokens only.
- **Hosts must be updated.** The host protocol is now at version 13 (model provider in `assignJob`; version 12 added the network policy in `startRunner`).
