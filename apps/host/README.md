# @orca/host

The `orca-host` daemon: runs on a user's machine, connects **outbound** to the hello-orca instance over WebSocket (no open ports needed), and on request starts a **runner as a Docker container** per project. Node 22, ESM, TypeScript strict; a single binary via Bun is planned for later.

## Requirements

- **Docker** (required; rootless or Docker Desktop also work). `orca-host join` checks this first and reports missing Docker, missing permissions, or a dead daemon.
- The **Claude Code CLI** (`claude`), signed in. It is detected on join (`claude --version`) and reported as capability `claude`.
- Optionally the **Codex CLI** (`codex`), signed in. It is detected the same way (`codex --version`, output `codex-cli 0.174.0`) and reported as capability `codex`. If it is missing, no capability is reported and Codex agents stay in the queue (with a reason).
- The **runner image** `orca-runner`: `docker build -f images/runner/Dockerfile -t orca-runner .` from the repository root (the hello-orca MCP server is built from the workspace; see [images/runner](../../images/runner/README.md)).

## Installation

```bash
pnpm install
pnpm --filter @orca/host build        # to apps/host/dist
node apps/host/dist/index.js --help   # or: pnpm --filter @orca/host exec orca-host --help
```

`package.json` contains the `bin` entry `orca-host` (`dist/index.js`); a global call as `orca-host` works e.g. with `pnpm link --global` in the `apps/host` folder.

## One command (published images)

The usual way to connect a machine: in the web app under **Hosts → Create join command**, copy the command for Windows (PowerShell) or Linux/macOS and run it on the machine. It runs `docker/orca-host.ps1` or `docker/orca-host.sh` of the server's version (`setup <link> --version <x.y.z>`): pulls `ghcr.io/oldjazjef/orca-host` and `orca-runner` (public, multi-arch), joins and starts the container `orca-host` (restarts with Docker). Both scripts work like the Windows script below (same mounts and paths, `/var/lib/orca-host` for config and sockets); on Linux the container runs with the user's uid and the group of the Docker socket. macOS hosts are not tested yet.

## Windows (Docker Desktop)

On Windows, `orca-host` does not run directly: Node cannot create Unix sockets there (`listen EACCES`), and the MCP server in the runner reaches the host only through such a socket. So on Windows `orca-host` itself runs as a Linux container in the Docker VM; host and runner then share a Linux file system (`/var/lib/orca-host` in the VM).

```powershell
docker build -f images/runner/Dockerfile -t orca-runner .
docker build -f docker/host.Dockerfile -t orca-host .
.\docker\orca-host.ps1 join <link>     # link from "Hosts" in the web app
.\docker\orca-host.ps1 run             # container "orca-host", restarts with Docker Desktop
.\docker\orca-host.ps1 status          # or: logs, stop
```

- If the instance runs via `docker compose` on the same machine, the script attaches the container to the Compose network `hello-orca_default`. The link must then point to `http://server:3000/hosts/join/<token>` (replace the host part of the link), because `localhost` inside the container is the container itself.
- The logins are mounted read-only from the Windows home, under the path the Docker daemon knows for it (`/run/desktop/mnt/host/c/Users/<name>`); `orca-host` gets this path as `HOME`. On Windows the GitHub CLI stores its data in `%APPDATA%\GitHub CLI`; the script mounts the folder under its daemon path and sets `GH_CONFIG_DIR` for `orca-host`, which mounts it from there into the **Git sidecar** (never into the agent's runner; there it is `~/.config/gh`). Its token must be in the file, not in the Windows credential store: `gh auth login --insecure-storage`. If `gh` is signed in, it also serves as the Git credential helper for github.com in the sidecar. Runner and sidecar use named Docker volumes (no additional bind mount), which also works with Rancher Desktop.
- The Claude login is in `%USERPROFILE%\.claude\.credentials.json`. If it has expired, choose "Sign in" in the web UI under **Hosts › Agent sign-ins** (see below). A new login in the terminal (`claude`, `/login`) is also picked up before the next job, without restarting the runner.
- The daemon runs as uid 1000 with group `root` (access to the VM's `/var/run/docker.sock`); the runners inherit uid 1000.

## Commands

```text
orca-host join <link> [--name <name>] [--capability <name[=version]>]... [--image <image>]
orca-host run [--server <url>]
orca-host status
```

**`join <link>`** (FR-SRV-07, FR-HOST-02/03): Any member creates the link `https://<server>/hosts/join/<token>` in the web app under "Hosts" of the workspace (single use, valid for 1 hour). The command checks Docker, detects `claude` and `codex`, exchanges the token for a host ID and a long-lived host token, and stores them in `~/.config/orca-host/config.json` (file mode `0600`, folder `0700`; `$XDG_CONFIG_HOME` and `$ORCA_HOST_CONFIG_DIR` are respected).

- `--name`: display name of the host (default: hostname).
- `--capability gpu` / `--capability comfyui=1.2`: custom capabilities (FR-HOST-03b), may be repeated. They are then stored in the `capabilities` entry of the config file and can be edited there by hand; they are reported again on every connect.
- `--image`: a different runner image (default `orca-runner`, also `runnerImage` in the config).
- `--security-opt <opt>`: passed to every runner as `docker run --security-opt`, may be repeated (`runnerSecurityOpts` in the config, also editable by hand; applies to newly started runners). The Codex CLI needs `--security-opt seccomp=unconfined`: its sandbox (bubblewrap) creates user namespaces, which Docker's default seccomp profile forbids (`bwrap: No permissions to create a new namespace`). Without the option, every command fails in Codex jobs. The option turns off the syscall filter of the runner container and thereby weakens its isolation; do not set it without Codex agents.

**`run`** (FR-SRV-09): Connects, reports capabilities, resources, and runner state (`hello`), sends heartbeats every 15 s, and executes `startRunner`/`stopRunner`. When the connection drops, it shows the status (`disconnected, retrying ...`) and reconnects with exponential backoff (1 s, 2 s, 4 s ... at most 60 s, with jitter). If the host is rejected (wrong token, removed, incompatible protocol version), it exits with an explanation. Ctrl+C stops it; running runner containers stay and are adopted on the next start. The limit on concurrent runners (`max_runners`, configurable in the web app) is additionally enforced locally.

**`status`**: Docker, joined instances, connection state of a running `run` (via `state-*.json` in the config folder), and its runners.

**Multiple instances (FR-SRV-10):** The configuration is organized per server URL; `join` with a link of another instance adds an entry. If there are several, `run --server <url>` selects the instance (one daemon per instance).

## Jobs

The server assigns jobs via `assignJob` (protocol version 5: with the agent's `capability`, its `permissions` (mode and approved commands), `limits` for time and turns, and the commit trailer `Orca-Job: #<n>`) and cancels them via `cancelJob`. `DockerJobExecutor` (`src/docker-job-executor.ts`) runs them in the runner container (FR-JOB-05 to 09, FR-MERGE-01, FR-AUD-02). Which CLI starts is decided by the agent's capability through the `CliAdapter` (`src/cli-adapter.ts`): `claude` → `claude -p`, `codex` → `codex exec`. Any other capability has no CLI; the job then fails before starting with a message.

1. **Worktrees:** Per repository `git fetch origin` and `git worktree add -B orca/job-<n> /work/job-<n>/<alias> origin/<start>`. The start is the job's branch (`branch`) if it already exists on `origin`, otherwise the default branch. Locally, every job works on `orca/job-<n>`, even if it publishes to a shared branch (plan: `orca/plan-<n>`): Git allows a branch in only one worktree. hello-orca remembers the commit afterwards as the starting point. Leftovers of an earlier run are removed beforehand.
2. **CLI headless:** The prompt consists of the team prompt, the agent prompt, the task, and a hello-orca note (folder structure, trailer, tools, no push; for `read_only` instead "change nothing, commit nothing"). The working directory is the worktree for a single repository, otherwise `/work/job-<n>` with one subfolder per repository. Every argument is its own entry in the argument list; there is no shell.

   **Claude** (`claude -p`, capability `claude`):
   `claude -p --output-format stream-json --verbose --max-turns <n> <mode flags> --mcp-config <mcp.json> <browser JSON> --strict-mcp-config --allowedTools <tools> -- <prompt>`, with `MCP_TOOL_TIMEOUT=3600000` (one hour, so that a question call does not abort early). Claude enforces the turn limit itself (`--max-turns`).

   **Codex** (`codex exec`, capability `codex`, Codex CLI 0.174.0):
   `codex exec --json --cd <working directory> <mode flags> -c approval_policy="never" -c mcp_servers.orca.command="node" -c mcp_servers.orca.args=["/opt/orca/runner-mcp/dist/index.js"] -c mcp_servers.orca.env={ORCA_MCP_SOCKET="<socket>"} -c mcp_servers.orca.tool_timeout_sec=3600 -c mcp_servers.orca.default_tools_approval_mode="approve" -c mcp_servers.browser.command="playwright-mcp" -c mcp_servers.browser.args=[...] -c mcp_servers.browser.default_tools_approval_mode="approve" [--add-dir <repo>/.git] -- <prompt>`. So the hello-orca MCP server is registered via `-c`, not via a file. `default_tools_approval_mode="approve"` is needed because with `approval_policy="never"`, Codex would otherwise reject every call to the hello-orca tools as "needs approval". The Codex CLI has no turn limit; hello-orca counts the `turn.started` events and aborts on overrun with "The turn limit of <n> turns was reached." If the configuration in `~/.codex/config.toml` uses further MCP servers, they run too (Codex has no `--strict-mcp-config`).

   **Model per agent (FR-TEAM-02):** If the agent specifies a model, `assignJob` carries it in the `model` field (protocol version 8), and the host puts `--model <name>` before the prompt, for Claude as for Codex (`claudeModelArgs`, `codexModelArgs`). Without a model, the flag is omitted and the CLI uses its default. The name goes to the CLI unchanged: aliases such as `sonnet` or `opus` (Claude) and full names such as `claude-sonnet-5-5` or `gpt-6.2-sol` (Codex). The web UI suggests fitting names per capability (`AGENT_MODEL_SUGGESTIONS` in `@orca/protocol`) but accepts any valid name; an unknown name is reported only by the CLI at start as a job error.

   **Permission mode per agent (FR-TEAM-02)**, taken from the agent per job:

   | Mode | Claude | Codex |
   |---|---|---|
   | `read_only` (Read only) | `--tools Read,Glob,Grep,WebSearch,WebFetch,Agent,TodoWrite --permission-mode dontAsk`: Bash, Edit, Write, and MultiEdit are not available to the CLI at all. No commit, no push. | `--sandbox read-only`. No commit, no push. |
   | `edit` (Edit files) | `--permission-mode acceptEdits` and `Bash` in `--allowedTools`: the whole shell in the isolated runner. | `--sandbox workspace-write` with `sandbox_workspace_write.network_access=true` (network for `npm install` and similar; writable are the working directory and each repository's `.git` via `--add-dir`). |
   | `edit_and_run` (Edit files and run approved commands) | `--permission-mode acceptEdits`, but only per approved command `--allowedTools Bash(<command>:*)`, e.g. `Bash(pnpm test:*)`. | Not supported: the host rejects the job, the server prevents the setting for Codex agents. |
   | `full` (Allow everything) | `--dangerously-skip-permissions` (no `--permission-mode`). | `--dangerously-bypass-approvals-and-sandbox`. Use only in isolated runners. |
   | Coordinator (`assignJob.coordinator`, mode `read_only`) | `--dangerously-skip-permissions` and `--disallowedTools Bash(git push:*) Bash(gh pr create:*) Bash(gh pr merge:*)`: shell, files, web, and subagents like Claude Code, so that it handles small tasks (trying things out, screenshots, board) itself. No commit, no push. | `--dangerously-bypass-approvals-and-sandbox`. No commit, no push. |

   In addition, in every mode: for Claude `WebSearch`, `WebFetch`, `Agent` (subagents), and `TodoWrite` in `--allowedTools`; for Codex `-c web_search="live"`.

   The hello-orca tools (`mcp__orca__post_message`, `mcp__orca__ask_human`, `mcp__orca__read_messages`) and the built-in browser (`mcp__browser`, all its tools) remain allowed in all modes. Approved commands are prefixes following Claude's rule syntax: `Bash(pnpm test:*)` applies to calls that begin with `pnpm test`, not to `pnpm install`. It has not been verified how Claude evaluates compound commands (`&&`, `;`) against a prefix rule; therefore shell operators, quotation marks, and line breaks are excluded at input (see `AllowedCommand` in `@orca/protocol`). The flags were chosen against `claude --help` and `codex exec --help` of version 2.1.337 and 0.174.0 respectively; a trial run without sign-in accepted the flags (no parser error); a run with sign-in is still open.
3. **Output (FR-JOB-06):** Every line of stdout is read as JSON. Claude: `system`, `assistant`, `result`; Codex (`src/codex-stream.ts`): `thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.started`/`item.completed` (agent message, command, MCP call, file change), and `error` (connection messages "Reconnecting ..." count as status, not as errors). Known events are translated; unknown ones are passed on as a status entry with their name, not discarded. If either CLI detects a reached usage limit, "usage limit" appears in the error text. The output is sent in batches as `jobOutput` with a running `seq` per job (every 500 ms or at 16 KB). Stderr appears as an error (for Codex as status, because the connection log lands there).
4. **After exit 0:** For `read_only`, the job ends here as `succeeded`, without commit and push. Otherwise, per repository with changes, `git add -A` and a commit "Orca-Job #<n>: <first line of the task>" with the trailer. Then hello-orca counts its own commits since the starting point; if more than 0, `git push origin HEAD:refs/heads/<branch>` is executed (`HEAD`, so that commits on the agent's own branch arrive too). Without own commits (e.g. a pure review) there is no push and no PR (FR-MERGE-01). If `origin` rejects the push because a parallel job of the same plan has already pushed, hello-orca fetches the branch, merges it, and tries up to three times; a conflict is a repository error. If `gh` is signed in in the container and the remote is on `github.com`, hello-orca looks for the branch's open PR (`gh pr list --head <branch> --state open`) and otherwise creates one (`gh pr create`); its URL is reported. Otherwise, or on a `gh` error, there is a compare link: GitHub (`compare`), GitLab (new merge request), Gitea/Forgejo (`compare`). Remotes as `https://`, `ssh://`, and `git@host:path` are treated alike.
5. **Result:** A `jobResult` with status, error, CLI summary, and per repository branch, push, commit count, PR or compare link. The worktrees are then removed; the branch stays.

**Built-in browser:** Besides the hello-orca MCP server, every job gets a second MCP server `browser`: [Playwright MCP](https://github.com/microsoft/playwright-mcp) (`playwright-mcp`, in the runner image) with the Chromium headless shell. With it, any agent, whether Claude or Codex, can open pages, click, fill in forms, read page snapshots, and take screenshots (tools `mcp__browser__browser_navigate`, `..._click`, `..._take_screenshot`, etc.). The arguments are in `browserMcpArgs` (`src/job-plan.ts`): `--headless --isolated --no-sandbox --executable-path /usr/local/bin/orca-headless-shell --output-dir /work/job-<n>/.browser`. `--isolated` keeps the profile in memory only, so no job sees another's cookies; every job starts its own browser, even if several jobs run in the same runner. `--no-sandbox` because Chromium's sandbox needs user namespaces, which Docker's default seccomp profile forbids; the container provides the isolation. The output folder is in the job folder but outside the worktrees (never in a commit) and is cleaned up with it. The browser runs in the runner container, so it reaches a dev server that the agent starts there at `http://localhost:<port>`, and the network as far as the container may. Claude gets the configuration as a JSON string as the second value of `--mcp-config` (the CLI accepts files and strings), Codex via `-c`. Verified with Claude Code 2.1.337 (the `init` event shows `browser` as `connected` with 25 tools, also with `--tools Read,Glob,Grep`), Codex 0.174.0 (`codex mcp list` with the `-c` values), and Playwright MCP 0.0.86 (navigation and screenshot over stdio). An agent run with sign-in is still open. The screenshots go back to the model as an image; showing them in the chat is not built in yet.

**Tools for agents (FR-MCP-01 to 05):** Every job gets a Unix socket through which the MCP server in the container (`/opt/orca/runner-mcp/dist/index.js`, package `apps/runner-mcp`) forwards its tool calls. For this, `AgentRelay` (`src/agent-relay.ts`) creates a folder with a random name under `<config folder>/run/<runnerId>/` before the start (mode `0700`), writes `mcp.json` (mode `0600`) in it for Claude with the server `orca`, which sets the environment variable `ORCA_MCP_SOCKET` to the socket in the container, and opens the socket (lines of JSON, protocol `agentRequest`/`agentResponse`, protocol version 5). Codex gets the same socket via `-c` (see step 2). The `open` method returns both paths. The host forwards every request to the server and returns the response to the waiting connection. If the connection has dropped, it resends open requests after the next `welcome`; the server then answers with the stored result without writing twice. After the job, the socket is closed and the folder removed. The socket path may be at most 100 characters long; otherwise the job aborts with a message.

The mounts are per runner, not per job, because mounts on a running container cannot be changed: the folder `run/<runnerId>` is mounted in the container as `/orca/jobs`. Two limits follow. First, all jobs of the same runner see the other jobs' socket folders (names and sockets), because they run in the same container as the same user. Second, Unix sockets over bind mounts may not work under Docker Desktop (macOS, Windows); this has not been verified there. Starting the Claude call with `--mcp-config` and `--strict-mcp-config` was verified against the flags of CLI `2.1.337`; a real run with sign-in is still open.

**Limits and cancellation (FR-JOB-08/09):** `limits.timeoutMs` applies to the whole run. On timeout and on `cancelJob`, the CLI's process group in the container is ended with SIGTERM, and after `killGraceMs` (10 s) with SIGKILL. Cancellation results in `cancelled` without commit and push; a timeout results in `failed` with a reason. A reached turn limit is an error (for Codex, hello-orca counts the turns itself, see step 2). If Claude starts via `setsid` in its own process group, signals also reach child processes (such as the CLI's tools).

**Usage limit (FR-RUN-09):** If the CLI reports its usage limit (Claude: "usage limit reached" and similar; Codex: "You've hit your usage limit"), the job ends as `failed` with an error text that contains "usage limit". The server does not evaluate this yet.

**Failure:** If the CLI ends with an error, nothing is committed. Unsaved changes in the worktree are then lost on cleanup; commits of an earlier run stay on the branch in the container until the container is removed.

**Connection loss (FR-SRV-09):** Job messages created without a connection are buffered (at most 2000; on overflow the oldest live output is dropped) and sent in order after the next `welcome`. Messages that were already on a dropped connection are not resent, because the server does not acknowledge yet; that comes with part B. If an already finished job is assigned again, it does not run again; instead its result is sent once more.

**Settings** (`src/job-config.ts`, fixed in code): batch interval 500 ms, at most 16 KB per `jobOutput`, wait before SIGKILL 10 s, buffer 2000 messages, 200 finished jobs kept in memory.

**Practical test of Git separation (Docker 29, test image from entrypoint, `orca-git` and `gh` on `node:22-bookworm`; the real CLIs and the apt step of the Dockerfile were not reachable in the sandbox):** Verified with the host's classes (`RunnerManager`, `DockerGitSidecar`, `DockerJobExecutor`) against an https Git server with basic auth (`git http-backend`) and an sshd (key from a mounted `~/.ssh`): mirror clone in the sidecar, clone in the agent from the mirror, two parallel jobs on the same branch (push rejected, fetch, merge, second push), push via https and ssh, the host's commit identity, a simulated malicious agent (sets `credential.helper`, `core.sshCommand`, `pushurl`, `insteadOf`, `core.hooksPath`, and hooks in its repository: no request outside the repository, none with credentials to foreign paths), no credentials in the agent (`~/.ssh`, `~/.git-credentials`, gh config, environment, file system search), `/orca/host-login` only with the permitted Claude/Codex files, `/etc/passwd` not writable, `su` without setuid, `NoNewPrivs: 1`, volume cleanup on `stopRunner`; with uid 1000 and with a foreign uid (4242).

**Practical test (jobs):** The flow was verified against a real container (`node:22-bookworm` with Git, a local bare repository as `origin`, a fake CLI in place of `claude`): success with commit and push, no changes, time limit, usage limit, and cancellation. The real Claude CLI and `gh` were not available.

## Coordinator and dependencies (step 7c)

- **Tools:** All hello-orca tools, including `request_job` and `propose_plan`, are in `--allowedTools` (`ORCA_TOOLS` is the protocol's `AgentToolName` enum). The prompt explains `request_job` only with the note to use it sparingly. Whether a job may submit the plan is decided by the server (only the Coordinator).
- **Protocol:** The host reports version 7 (`HOST_PROTOCOL_VERSION`). The new tools go through the familiar `agentRequest` path; the host changes nothing in execution for them.
- **Tests:** `test/job-plan.test.ts` (note on `request_job`, tool list) and `test/permissions-argv.test.ts` (`--allowedTools` with the new tools).

## Change sets and merge (step 7b)

- **Merge (`mergeChangeSet`):** `ChangeSetExecutor` (`src/change-set-executor.ts`) runs the `gh` commands in the **Git sidecar** (short-lived container with the host owner's credentials, without a checkout and never in the agent's container), as an argument list without a shell with `--repo [HOST/]OWNER/REPO`, derived from the pull request's address (`ghRepoOfPullRequest`). First it checks **all** PRs with `gh pr view <n> --json state,mergeable,mergeStateStatus`. If one has a conflict (`CONFLICTING` or `DIRTY`), the run ends with `conflict`; if one is blocked (e.g. `BLOCKED`, `DRAFT`, `UNKNOWN`) or not open, it ends with `failed`. In both cases nothing is merged. Only if all are mergeable does it merge in the order `mergeOrder` with `gh pr merge <n> --<method> --delete-branch=false`.
- **Partial success:** If a merge fails after the first, the run ends with `partially_merged` (otherwise `failed` if nothing was merged yet). GitHub cannot perform merges across several repositories atomically; that is the known limit. The report names the state and the merge commit per repository (from `gh pr view <n> --json state,mergeCommit`; if missing, it is omitted).
- **PR status (`refreshChangeSet`):** The same classification without a merge; the report goes to the server as `prStatus`. An error or an unexpected response affects only that repository (state `unknown` with a reason).
- **Gh responses:** Every `gh` response is validated with Zod (`GhPrView`, `GhMergedPrView`, `GhPrUrl`), including the `--json` output. A non-matching response is an error, not a stall.
- **Conflict job:** With `assignJob` and `existingBranch`, `origin/<branch>` must exist; the job continues it and updates the existing PR (like every job whose branch already exists: plan, follow-up task, retry).
- **Structure:** `DockerJobExecutor` and `ChangeSetExecutor` share the `DockerGitSidecar` (`src/git-sidecar.ts`); `DockerJobExecutor` and `RunnerManager` also use it for mirror and push. Without change-set execution in the client, the host reports `failed` with "This host cannot merge change sets."
- **Tests:** `test/change-set-executor.test.ts` (pre-check, order, conflict, blocking, partial success, unexpected output), `test/change-set-plan.test.ts` (classification, argument lists, Zod parsing), `test/docker-job-executor.test.ts` (conflict job on an existing branch).

## What the runner gets

The host separates two containers: the **runner** (the agents run here with a full shell; the network is restricted to an allowlist by default, see "Network allowlist") and the short-lived **Git sidecar** (only there are the host owner's Git, SSH, and GitHub credentials). The agent cannot read them, neither via the file system nor via `/proc` (own PID namespace, nothing shared except three Docker volumes).

For each `startRunner`, the host first creates the volumes `orca-mirror-<runnerId>`, `orca-project-<runnerId>`, and `orca-work-<runnerId>` and has the sidecar (`docker run --rm --entrypoint /usr/local/bin/orca-git ...`) create a **mirror** `/orca/mirror/<alias>.git` per repository from the real URL (with the credentials). Then it starts `docker run --init --name orca-runner-<runnerId>` with the labels `orca.managed`, `orca.runner-id`, `orca.project-id`, `orca.layout=3`, and `orca.egress` (`allowlist` or `open`), the environment variables `ORCA_RUNNER_ID`, `ORCA_PROJECT_ID`, `ORCA_REPOSITORIES` (JSON list of alias and default branch, **without URL**), `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL`/`GIT_COMMITTER_NAME`/`GIT_COMMITTER_EMAIL` (from the host's `git config --global user.name/user.email`, otherwise "hello-orca"), a healthcheck (`/tmp/orca-ready`, created by the entrypoint after cloning; only then does the host report `running`), `--security-opt no-new-privileges` (in addition to `runnerSecurityOpts`), and `--user <uid>:<gid>` of the host user (not on Windows). The entrypoint clones each repository from the mirror (local path, without credentials) to `/project/<alias>`; `origin` is the mirror.

| Volume | Runner (agent) | Git sidecar |
|---|---|---|
| `orca-mirror-<runnerId>` → `/orca/mirror` | read-only | read-write (only it writes the mirror and its configuration) |
| `orca-project-<runnerId>` → `/project` (clones) | read-write | read-only (worktrees point via the `.git` file to `/project/<alias>/.git`) |
| `orca-work-<runnerId>` → `/work` (the jobs' worktrees) | read-write | read-only |

The flow of a job:

1. **Fetch:** The sidecar updates the mirror (`orca-git mirror-sync`), the agent container fetches from it (`git fetch origin`) and creates the worktree.
2. **Push:** The agent commits in the worktree (identity from the environment). Then the sidecar fetches the worktree's `HEAD` into its **own** mirror and pushes from there, hardened, to the explicit repository URL (`orca-git push`). The agent's repo-local configuration (`credential.<url>.helper`, `core.sshCommand`, `core.hooksPath`, `url.*.insteadOf`, `remote.*.pushurl`, hooks) cannot redirect the push or capture credentials, because no Git command with credentials ever runs in an agent's repository. If the remote rejects (parallel job on the same branch), the host updates the mirror, the agent fetches the state and merges it, and the push is repeated (up to three times).
3. **Pull requests:** `gh auth status`, `pr list`, `pr create` run in the sidecar with `--repo <owner>/<name>` and `--head <branch>`.

In addition, the config folder's `run/<runnerId>` folder is mounted as `/orca/jobs` (writable); it contains the job sockets (see the Jobs section).

**CLI logins in the runner:** A staging folder (`host-login/` in the config folder, `src/mounts.ts`) is mounted read-only at `/orca/host-login/...`; before every runner start and every job, the host copies only these entries into it (modification times are preserved so that the comparison in the container detects newer files). The entrypoint copies them into a writable home in the container:

| On the host | Purpose |
|---|---|
| `~/.claude/.credentials.json`, `settings.json`, `settings.local.json`, `CLAUDE.md`, `commands/`, `agents/` | Claude login and settings (FR-RUN-03); **not** the rest of `~/.claude` (`projects/` with session histories, `history`, ...) |
| `~/.claude.json` | the CLI's account settings |
| `~/.codex/auth.json`, `config.toml` | Codex login (FR-HOST-08); not sessions or logs |

**Credentials only in the sidecar** (read-only, each only if present; the sidecar copies them into a volatile home):

| On the host | Purpose |
|---|---|
| `~/.ssh/` | SSH keys for cloning and push (`known_hosts` is included, unknown hosts are accepted on first contact) |
| `~/.git-credentials` | HTTPS credentials of the `store` helper |
| `~/.config/gh/` or `GH_CONFIG_DIR` | GitHub CLI login for pull requests (FR-MERGE-01) and as the credential helper for github.com; a GitHub login signed in via hello-orca (Hosts › Sign-ins) takes precedence and arrives via standard input |

`~/.gitconfig` is no longer mounted: only `user.name` and `user.email` are read (see above). For foreign uids (everything except 1000), the host mounts a supplemented `/etc/passwd` read-only over `/etc/passwd` (`src/passwd.ts`), because `ssh` in the sidecar requires a passwd entry and `/etc/passwd` in the image is no longer writable.

**Cleanup and adoption:** `stopRunner` removes the container and all three volumes (likewise a runner terminated by Docker whose container has vanished). On start, `orca-host` adopts only containers with the label `orca.layout=3`; containers from an older version (credentials in the agent's container, no volumes) are **not** adopted but removed, so that these credentials do not live on. Running jobs on them are lost; the server restarts the runner if needed.

**Known limits of the separation:** Submodules of private repositories cannot be cloned in the agent, Git LFS objects are not loaded (pointer files instead of content), and `git fetch` in the agent knows only the mirror's state (updated by the host before every job and every push retry). An agent cannot manipulate the mirror (read-only).

## Network allowlist (plugin "Network")

`startRunner` carries `network` (`{ mode: "open" }` or `{ mode: "allowlist", allow: [...] }`, protocol version 12). The allowlist is the built-in list (`NETWORK_DEFAULT_ALLOW` in the protocol: Anthropic, OpenAI/Codex, package sources, GitHub read-only) plus the project's hosts. The server computes it when the runner starts; changes in the plugin apply from the next start. As before, the server rejects older hosts (version < 12) with `incompatible_version`.

**Open** (plugin switched off): as before, default network, no proxy.

**Allowlist:** For each runner, the host sets up the following using only the `docker` CLI (`network create --internal`, `run --network`, `network connect`; no iptables, no changes to the host, so it also works with Docker Desktop and Rancher Desktop):

1. `docker network create --internal orca-net-<runnerId>`: a network without a route to the outside (labels `orca.egress-network`, `orca.runner-id`).
2. The **egress proxy** `orca-proxy-<runnerId>` (same image, `--entrypoint node /opt/orca/egress-proxy/dist/index.js`, source in `apps/egress-proxy`): on the internal network and additionally on the default network (`docker network connect bridge`), `--cap-drop ALL`, `no-new-privileges`, `--read-only`, 128 MB, 128 processes, without the label `orca.managed` (so it does not count as a runner). The allowlist is in `ORCA_EGRESS_ALLOW` as JSON.
3. The runner **only** on the internal network, with `HTTP_PROXY`/`HTTPS_PROXY`/`http_proxy`/`https_proxy=http://orca-proxy-<runnerId>:3128` and `NO_PROXY=localhost,127.0.0.1`. `NODE_USE_ENV_PROXY=1` makes Node's own `fetch` use it too (Corepack needs this to download pnpm and yarn). Claude Code, Codex, npm, pip, and curl use the proxy; the built-in browser gets `--proxy-server` (`browserMcpArgs`). Anything that ignores the proxy has no route: even DNS resolution of external names fails in the runner.

The proxy is an HTTP forward proxy for `http://` (port 80) and `CONNECT host:443` (tunnel, no TLS interception). It allows a host if it appears in the allowlist exactly or via `*.suffix` (any subdomain, not the suffix itself). It rejects IP literals (including decimal, hex, and IPv6 notations) and other ports, resolves the name itself, and rejects if **any** address is loopback, private (RFC 1918, `fc00::/7`), link-local (`169.254/16` including cloud metadata, `fe80::/10`), CGNAT (`100.64/10`), multicast, reserved, or `0.0.0.0`. It connects to the checked address (no second resolution, no DNS rebinding). Rejected requests get `403` with a short reason; every decision is a JSON line on the proxy's standard output.

**Showing blocked hosts:** At the end of every job, the host reads the rejections since the job started (`docker logs --since`, timestamp from the Docker daemon's clock) and, if there were any, appends a line to the job output: "Network: blocked were example.com (3x) ... - allow in the "Network" plugin". What is blocked in principle (IP addresses, internal addresses, other ports) is listed separately.

**Cleanup and adoption:** `stopRunner`, a failed start, and a vanished or terminated runner remove the proxy container and network (after the runner container attached to the network), like the volumes. When the daemon starts, `orca-host` adopts a runner with `orca.egress=allowlist` only if its proxy is still running; otherwise it is removed together with proxy, network, and volumes. It cleans up proxy containers and networks without an adopted runner. `RUNNER_LAYOUT` is 3: containers from layout 2 had an open network and are not adopted. The Git sidecar and the sign-in flow stay on the default network (trusted, they need GitHub and OAuth).

**Limits:** Allowed hosts remain a way out (exfiltration of source code, project variables, and one's own login to them is possible). The tunnel is not decrypted: an allowed host with shared CDN infrastructure ("domain fronting") cannot be distinguished from another. The proxy also listens on the default network; other containers there could use it but would only reach allowed hosts. The agents' web access (WebFetch, browser) reaches only allowed hosts; web search runs server-side at Anthropic and keeps working.

**Practical test of the network allowlist (Docker 29, test image from `node:22-bookworm` with entrypoint and proxy; the real runner image could not be built in the sandbox):** Verified with `RunnerManager` and `CliDocker`: the runner is attached only to the `--internal` network; allowed hosts via HTTP and HTTPS CONNECT (a test server in a Docker network with the documentation address 198.51.100.0/24, reachable by the proxy via `docker network connect`) and `*.suffix` pass, the suffix itself does not; disallowed hosts, IP literals (`169.254.169.254`, Docker gateway, decimal form, `::1`), and an allowed name with a private address (`10.77.0.5`) result in 403; `curl --noproxy '*'`, `net.connect`, and DNS resolution in the runner fail without a route; `docker logs --since` returns the blocked hosts; `adoptExisting` adopts runners together with the proxy; `stopRunner` removes container, network, and volumes. Open mode stays on the default network without a proxy.

## Security and limits

### Signing in from hello-orca (FR-HOST-09)

Under **Hosts › Agent sign-ins**, every member sees the status per host and provider; the owner can sign in or renew there:

- **Claude:** `claude setup-token` runs in a short-lived container from the runner image. hello-orca shows the link to claude.ai; then paste the code shown there into hello-orca. The result is a token valid for one year without a refresh token: it cannot invalidate the login in the terminal and vice versa. The runner gets it per job as `CLAUDE_CODE_OAUTH_TOKEN`.
- **Codex:** `codex login --device-auth` (link and device code). Sign-in by device code must be allowed in the ChatGPT settings. Codex renews its token itself; the newer state is copied back to the host after every job.
- **GitHub:** `gh auth login --web` (link and device code); also serves as the Git credential helper.

The credentials are in `agent-logins/` in the config folder (folder 0700, files 0600), go into the container via standard input (never as an argument), and never to the server. Only status, link, device code, and Claude's confirmation code pass through the server (just passed through, not stored). Without a hello-orca login, the CLI's login on the machine applies; it is picked up fresh from the mount before every job as soon as it is newer. If a provider rejects the CLI, the host reports the login as expired and the job waits for the new sign-in. "Check again" forgets the rejection, e.g. after signing in in the terminal.

- **Logins never leave the host (FR-HOST-08).** The files are only mounted locally into the container; only capabilities, resources, versions, and runner states go to the server. The `config.json` file contains the host token (mode `0600`); anyone who reads it can connect as this host. In the web app, the token can be revoked at any time by removing the host.
- In the agent's container there is a **copy** of the Claude and Codex logins (in the writable container file system, gone when the container is removed). The mounts themselves are read-only. **Residual risk:** An agent in the container can read and use these two CLI logins (the CLIs need them to work), and its network is not restricted; members or a prompt injection (web page, issue, repository) can therefore send them outside. Git, SSH, and GitHub credentials, by contrast, are **not** in the agent's container (see "What the runner gets"). Runners of other users (policy `everyone in the project`, later) run with **your** credentials: check the terms of use of Anthropic and OpenAI beforehand.
- Updated OAuth tokens of the CLI are not written back to the host by the container. If the token expires, a new `claude /login` on the host and a new runner help.
- **Adding repositories:** Only owners and admins (`POST/DELETE .../repositories`), because the host clones every registered URL with the host owner's credentials. The URLs are checked before the start with the same rule as in the server.
- **Not supported:** Logins in the operating system keychain (macOS Keychain, `gh auth` with keychain storage), ssh-agent forwarding, credential helpers such as `osxkeychain` (only files are mounted), SSH keys with a passphrase (no interactive unlocking). For `gh`, the token must be in `~/.config/gh/hosts.yml` (`gh auth login --insecure-storage`). For private HTTPS repositories, use `~/.git-credentials` or an SSH key without a passphrase.
- The daemon's Docker access equals that of the user who starts it; whoever may operate Docker has far-reaching rights on the machine. The repository URLs from the server are checked before the start with the same rule as in the server (only `https`, `ssh`, `git@host:path`).
- Docker is driven via the `docker` CLI (`child_process.execFile`, no shell). This preserves type safety (outputs are parsed with Zod, no dependency with incomplete types) and respects `DOCKER_HOST` and contexts.

## Scripts

| Script | Description |
|---|---|
| `build` | builds `@orca/protocol` and compiles to `dist/` |
| `dev` | watch build |
| `start` | `node dist/index.js` |
| `typecheck`, `lint` | `tsc --noEmit`, ESLint (`strictTypeChecked`) |
| `test` | Vitest: Docker adapter, runner management (fake Docker), WebSocket client against a fake server (reconnect, backoff, watchdog, buffer), job execution against a fake container exec (worktrees, arguments, modes, commit/push/PR, cancellation, time and turn limits, CLI selection), arguments per mode and CLI (`permissions-argv.test.ts`), Codex JSONL (`codex-stream.test.ts`), capability detection, agent relay with real Unix sockets, stream JSON, batching, CLI and configuration |

## Layout

```
src/
├── index.ts           Entry point (shebang, signals)
├── cli.ts             Arguments with node:util parseArgs
├── commands.ts        join, run, status
├── client.ts          WebSocket client: hello, heartbeat, reconnect with backoff
├── runner-manager.ts  Start, monitor, stop runner containers, limit; create mirror, clean up volumes
├── egress.ts          Network allowlist: read blocked hosts from the proxy log, note at job end
├── git-sidecar.ts     Git sidecar (`docker run --rm`, `orca-git`): mirror, push, gh
├── mounts.ts          CLI login staging (agent) and credential mounts (sidecar only)
├── git-identity.ts    Commit identity from the host's Git configuration
├── passwd.ts          supplemented /etc/passwd for foreign uids
├── docker.ts          DockerAdapter (interface) and CliDocker
├── capabilities.ts    detect claude/codex, custom capabilities
├── job-executor.ts    JobExecutor (interface) and JobExecutorStub (placeholder for tests)
├── docker-job-executor.ts  Jobs in the container: worktrees, CLI, commit, push, PR, cleanup
├── cli-adapter.ts     CliAdapter (interface), Claude and Codex adapters, selection by capability
├── container-exec.ts  Commands in the container (docker exec without a shell)
├── job-plan.ts        Paths, prompt, Claude arguments and mode flags, MCP configuration, commit and compare links (pure)
├── codex-plan.ts      Codex arguments, sandbox and approval flags per mode, MCP overrides (pure)
├── agent-relay.ts     Socket per job: forward tool calls to the server, retry after reconnect
├── stream-json.ts     Zod schemas for Claude's stream output, line splitting, usage limit
├── codex-stream.ts    Zod schemas for the JSONL output of `codex exec --json`
├── output-batcher.ts  Bundle jobOutput (interval, 16 KB, seq)
├── outbox.ts          Buffer for job messages during an interruption
├── job-config.ts      Defaults for output, wait times, and buffer
├── config.ts          Configuration file per server URL
└── enroll.ts, link.ts, exec.ts, errors.ts, version.ts
```
