# Harness and plugins

The harness is everything hello-orca puts around the agent: tools in the runner, environment, checks, limits. It is made up of plugins. They are switched on and off and configured per project under **Settings → Harness** (owners and admins only). Without a saved setting, the plugin's default applies. The server resolves the plugins into a `JobHarness` when a job starts; the host knows only that, not the plugins.

| Plugin | Default | Effect |
| --- | --- | --- |
| Files (`scratchpad`) | on | "Files" tab with References, MCP tools `list_files`, `read_file`, `write_file`, `list_references`, `read_reference`. Off: tab gone, tools gone, access via the host is rejected with 403. The data is preserved. |
| Board (`board`) | on | "Board" tab, tools `board_*`. Behaves like Files. |
| Runner browser (`browser`) | on | Playwright MCP in the runner. |
| Custom MCP servers (`mcp-servers`) | off | Additional MCP servers per project; `${NAME}` is replaced by project variables. |
| Variables and secrets (`environment`) | off | Environment variables for all jobs. Secrets are write-only in the UI; the host masks them in the output. |
| Verify loop (`verify`) | on | Checks run before the PR in every changed repository: your own command, or detected from the repository (package.json scripts `typecheck`/`lint`/`test`, `build` only without them, dependencies installed first; `cargo test`; `go vet` + `go test`; `pytest`; `flutter`/`dart analyze` + `test`; otherwise `make check`/`make test`; only tools installed in the runner). On red, the same agent gets the output and repairs, up to N rounds (default 2, at most 5); after that the job fails or the PR carries a warning. The result is shown on the job ("Checks") and red checks block auto-merge, also in repositories without CI. |
| Resume session (`session`) | on | Follow-up questions and retries resume the Claude or Codex session. |
| Project memory (`memory`) | off | Notes that go into every prompt; the Coordinator maintains them with `memory_write`. |
| Usage and costs (`usage`) | on | Tokens and costs per job in the thread; optionally a cap per job (Claude). |
| Loop protection (`limits`) | on | Upper limits per automatic chain: jobs (default 25), run time of the agents (default 6 h), optionally costs and tokens. A chain starts with a job a human started (message, follow-up, retry, reply) and contains everything hello-orca or the coordinator starts from it on its own (plan steps, `request_job`, failure analyses, new attempts, automatic conflict jobs, approval runs). At the limit, further jobs of the chain wait; the main chat says so and the job card offers "Continue chain" (limits apply once more) or "Stop chain" (waiting jobs are cancelled). Running jobs are not interrupted. |
| Network (`network`) | on | Allowlist for the runners' network access: built-in list (Anthropic, OpenAI, package sources, GitHub read-only) plus custom hosts (`api.example.com` or `*.example.com`). Enforced by the host via an internal Docker network and an egress proxy; WebFetch and browser reach only allowed hosts, web search (server-side at Anthropic) keeps working. Blocked hosts are listed at the end of the job output. Applies from the runner's next start. Off: open network. |
| Sandbox limits (`sandbox`) | off | CPU, memory, processes per runner; also apply to running runners. |

Recurring jobs used to be the plugin "Scheduled jobs"; they are now schedules of their own under **Settings → Schedules** (see [schedules.md](schedules.md)). Existing entries were moved there by the migration.

## Limits and open points

- **Secrets are encrypted in the database with AES-256-GCM.** The key is supplied by `ORCA_SECRET_KEY` (32 bytes, base64, e.g. `openssl rand -base64 32`); if omitted, the server creates `secret.key` in the data folder. The key belongs in the same backup as the database: without it, the secrets are unreadable. Old plaintext values are encrypted on start. On the host and in the runner, the values still exist in plaintext (environment variables); in the output they are masked.
- **Resume session works for Claude (`--resume`) and Codex (`codex exec resume`).** A follow-up only resumes a session of the same CLI; a different agent type starts fresh. Agents on a model provider (API key, Ollama, OpenRouter) run through the same CLIs and resume too. If the session file is missing on the host, the job starts fresh.
- **The sandbox does not limit network access;** the "Network" plugin handles that. Its allowlist does not protect against exfiltration to allowed hosts (e.g. Anthropic, GitHub, or an approved host), and the tunnel is not decrypted.
- **Only Claude reports costs.** Codex provides tokens only.
- **The loop protection counts run time and costs only of finished or running jobs;** a job that starts just below a limit runs to its end (its own time limit still applies).
- **Detected checks need the tools in the runner.** The runner image has Node.js with npm and Corepack (pnpm, yarn); for Rust, Go, Python or Flutter set your own command or extend the image. If nothing is detected, the job is not checked and says so in its output.
- **Hosts must be updated.** The host protocol is now at version 14 (verify loop with detected checks; version 13 added the model provider in `assignJob`).
