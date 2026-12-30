# Runner image

Container image in which the agents run. It is based on `node:22-bookworm-slim` with `git`, `git-lfs`, `openssh-client`, and the **GitHub CLI** `gh`, plus the two agent CLIs: the **Claude Code CLI** (`@anthropic-ai/claude-code`, version via `--build-arg CLAUDE_CODE_VERSION=...`, default `2.1.337`) and the **Codex CLI** (`@openai/codex`, version via `--build-arg CODEX_VERSION=...`, default `0.174.0`). Both versions are pinned. Also built in is the hello-orca MCP server `apps/runner-mcp` (tools `post_message`, `ask_human`, `read_messages`), which Claude and Codex use alike.

**Built-in browser:** [Playwright MCP](https://github.com/microsoft/playwright-mcp) (`@playwright/mcp`, version via `--build-arg PLAYWRIGHT_MCP_VERSION=...`, default `0.0.86`, global as `playwright-mcp`) and, for it, only the **Chromium headless shell** with system libraries (`playwright-mcp install-browser --with-deps --only-shell chromium`), not a full Chromium. The browsers live under `/opt/orca/browsers` (`PLAYWRIGHT_BROWSERS_PATH`); `/usr/local/bin/orca-headless-shell` points fixedly to the headless shell so that the host knows its path without the Playwright revision and architecture. The host starts its own browser per job (see [apps/host](../../apps/host/README.md)). This makes the image about 300 MB larger (estimate, not measured). The download comes from `cdn.playwright.dev`.

**Python:** Python 3 with `pip`, `venv` and Pillow, plus `cwebp` (Debian packages `python3`, `python3-pip`, `python3-venv`, `python3-pil`, `webp`), for asset scripts of projects. Debian blocks `pip install` into the system, so further packages go into a virtual environment outside the repository: `python3 -m venv --system-site-packages /tmp/venv && /tmp/venv/bin/pip install numpy`. PyPI is on the built-in network allowlist.

**`gh`** comes from the official GitHub apt repository (`cli.github.com/packages`, signed with its key). It installs the repository's current version; a fixed version would be `apt-get install gh=<version>` (package version with Debian suffix, e.g. `2.x.y-1`). The Claude CLI, by contrast, is pinned to `2.1.337`. `gh` exists only for pull requests and runs exclusively in the Git sidecar (see below), never in the agent's container.

```bash
docker build -f images/runner/Dockerfile -t orca-runner .
```

The build context is the repository root because the MCP server comes from the pnpm workspace. `.dockerignore` lets through only `images/runner` and the packages the build stage needs. The first stage `runner-mcp-build` installs pnpm (`npm install -g pnpm@9.15.0`), builds `@orca/runner-mcp` with `@orca/protocol`, and copies it with `pnpm deploy --prod` to `/opt/orca/runner-mcp`. The runtime stage takes over this folder; the server starts as `node /opt/orca/runner-mcp/dist/index.js`, and the host sets the socket for it via `ORCA_MCP_SOCKET`.

You do not start the container yourself; `orca-host` does (see [apps/host](../../apps/host/README.md)), as `orca-runner-<runnerId>`.

## Egress proxy

The same image contains the egress proxy under `/opt/orca/egress-proxy` (source `apps/egress-proxy`, without runtime dependencies, built in the build stage `egress-proxy-build`). For runners with a network allowlist, the host starts it as its own container: `docker run --entrypoint node ... orca-runner /opt/orca/egress-proxy/dist/index.js`, with the allowlist as JSON in `ORCA_EGRESS_ALLOW` (port 3128, `ORCA_EGRESS_PORT`). Rules and structure: [apps/host](../../apps/host/README.md), section "Network allowlist". CI (`runner-image-check.yml`) verifies that the proxy starts in the built image and rejects disallowed hosts and IP addresses with 403.

## Two containers, two roles

The same image serves two purposes. The host starts both; the host owner's Git, SSH, and GitHub credentials exist only in the second.

| | Runner (the agent's container) | Git sidecar |
|---|---|---|
| Start | `docker run --detach ... orca-runner-<runnerId>`, runs as long as the runner lives | `docker run --rm --entrypoint /usr/local/bin/orca-git ...`, short-lived per command |
| Entrypoint | `orca-runner-entrypoint` | `orca-git` |
| Runs inside | Claude/Codex with a full shell; network only via the egress proxy (allowlist) | only `git` and `gh` with fixed arguments built by the host |
| CLI logins (Claude, Codex) | yes, only the permitted files | no |
| `~/.ssh`, `~/.git-credentials`, gh login | **no** | yes, mounted read-only and copied transiently to `$HOME` |
| Mirror `/orca/mirror` | read-only | read-write |
| `/project`, `/work` | read-write (volumes) | read-only (same volumes) |
| PID namespace, file system | own | own (nothing shared, only the three volumes) |

There are three Docker volumes per runner: `orca-mirror-<runnerId>`, `orca-project-<runnerId>` (`/project`), and `orca-work-<runnerId>` (`/work`). They are removed with the runner.

## Runner entrypoint

`entrypoint.sh` is deliberately a small POSIX `sh` script (no separate TypeScript build for three steps). It needs only `node` for parsing JSON:

1. Copies the host's **CLI logins** (Claude and Codex only), mounted read-only under `/orca/host-login`, into a writable `$HOME`. Of `~/.claude`, only `.credentials.json`, `settings.json`, `settings.local.json`, `CLAUDE.md`, `commands/`, and `agents/` are visible there (the host copies them into its own staging folder; `~/.claude/projects` with the session histories etc. is missing), plus `~/.claude.json`. Of `~/.codex`, only `auth.json` and `config.toml` are visible (mode 600). Before every job, `orca-host` takes over the logins again (newer files from the mount or the hello-orca login), see `apps/host/README.md`. Git configuration, SSH keys, `.git-credentials`, and the gh login are not included.
2. Reads `ORCA_REPOSITORIES` (JSON list of `{alias, defaultBranch}`, without URL), validates each entry (alias `^[a-z0-9][a-z0-9-]{0,62}$`, branch not starting with `-`), and clones to `/project/<alias>` **from the mirror** `/orca/mirror/<alias>.git` (local path, without credentials; `origin` is the mirror). The Git sidecar created the mirror beforehand from the real URL with the host's credentials. If a clone fails, the container exits with an error code, and the host reports `failed` together with a log excerpt.
3. Creates `/tmp/orca-ready` (healthcheck: only then does the host report `running`) and waits (`sleep infinity`).

The commit identity comes not from a `.gitconfig` but from the environment variables `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`, and `GIT_COMMITTER_EMAIL`, which the host reads from `git config --global user.name/user.email` (without configuration: "hello-orca" / `noreply@hello-orca.invalid`). `git lfs install` no longer runs: LFS files appear as pointer files (no LFS server behind the local mirror).

Codex does not register the hello-orca MCP server via a file in the image but via a `-c` override at start (see apps/host). `CODEX_HOME` stays the default `~/.codex`.

Jobs do not run via the entrypoint: the host starts them with `docker exec` (the container's user, argument lists without a shell). For this, the image creates `/work` (writable for arbitrary uids). The jobs' worktrees live there (`/work/job-<n>/<alias>`); the clones under `/project/<alias>` remain and provide the Git history.

The container runs as user `runner`; the host additionally starts it with its `uid:gid` so that mounted files are readable. That is why `/project`, `/work`, `/orca/mirror`, and `$HOME` are writable for arbitrary uids (only inside the container). `/etc/passwd`, by contrast, is **not** writable (no more `chmod 0666`: otherwise the agent could add a uid-0 user and become root via `su`). If the image does not know the host user's uid (anything except 1000), the host creates a copy of `/etc/passwd` supplemented with this uid in its config folder and mounts it read-only over `/etc/passwd`; `ssh` in the sidecar requires a passwd entry.

## Image hardening

- No setuid/setgid files: the last build step runs `find / -xdev -perm /6000 -type f -exec chmod a-s {} +`. `su`, `mount`, and relatives give the agent no privileges.
- The host always starts runner **and** sidecar with `--security-opt no-new-privileges` (in addition to the configured `securityOpts`); the sidecar additionally with `--cap-drop ALL`.
- An agent therefore cannot raise its privileges in the container, and `/etc/passwd` is immutable.

## Git sidecar (`orca-git`)

`orca-git.sh` (in the image as `/usr/local/bin/orca-git`) knows three commands; the host supplies all arguments (they are still validated: alias, branch, URL form, job number):

- `mirror-sync <alias> <url> <default-branch>`: creates `/orca/mirror/<alias>.git` (bare) and fetches `refs/heads/*` and `refs/tags/*` from the real URL (`git fetch <url> '+refs/heads/*:refs/heads/*'`; the URL is not in the mirror's configuration). The host calls this when the runner starts and before every fetch of a job.
- `push <jobnr> <alias> <url> <branch>`: fetches the worktree's `HEAD` at `/work/job-<jobnr>/<alias>` into the **own** mirror (`refs/orca/push/job-<n>`, file protocol only, without credentials and without hooks) and pushes from there to the explicit URL. A Git command with credentials never runs in a repository the agent can modify: repo-local configuration (`credential.<url>.helper`, `core.sshCommand`, `core.hooksPath`, `url.*.insteadOf`, `remote.*.pushurl`, hooks) remains ineffective. Hardened with `-c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.allow=never -c protocol.https.allow=always -c protocol.ssh.allow=always -c push.gpgSign=false`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_TERMINAL_PROMPT=0`, and `GIT_SSH_COMMAND="ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes"`. Credential helper: first reset, then `store --file=<copy of ~/.git-credentials>` and, if a gh login is present, `gh auth git-credential` for github.com (like `gh auth setup-git` used to). If the push is rejected (parallel job on the same branch), the host updates the mirror, the agent fetches the state and merges it, and the host pushes again.
- `gh auth status | pr list | pr view | pr create | pr merge | pr close`: GitHub CLI without a checkout; the host passes `--repo <owner>/<name>` from the repository URL (`https://github.com/o/r(.git)`, `git@github.com:o/r(.git)`, `ssh://git@github.com/o/r(.git)`) or from the pull request's address. The gh configuration is copied into a transient `$HOME`; the GitHub login signed in via hello-orca arrives via standard input (`ORCA_GH_HOSTS_STDIN=1`).

The sidecar runs with the host's `uid:gid`, `$HOME` is `/home/runner`; the copied keys and credentials are deleted on exit (the container disappears anyway with `--rm`).

## Residual risk

- **The agent can read its own Claude/Codex login.** The CLIs need it to work (`~/.claude/.credentials.json`, `~/.claude.json`, `~/.codex/auth.json`, a Claude token stored in hello-orca as `CLAUDE_CODE_OAUTH_TOKEN`). Anyone who can steer an agent (a member, or prompt injection via a web page, an issue, or a repository) can read out and use this login. Reduced: it sees only the files the CLI needs, not their histories.
- **The agent's network is restricted to an allowlist by default** (plugin "Network", enforced: the runner is attached only to an internal Docker network and reaches the network solely via the egress proxy; see [apps/host](../../apps/host/README.md)). Residual risk: whatever the agent may read (the project's source code, the named logins, project variables) it can send to **allowed hosts** (Anthropic, OpenAI, package sources, GitHub read-only, and the hosts the project approves); the tunnel is not decrypted (no protection against domain fronting via shared CDNs). If the "Network" plugin is switched off, the network is open as before.
- The agent can still read its Claude/Codex login, but with the allowlist it can send it or use it only at allowed hosts. Note: hosts where anyone can write with their own account (github.com, npm, PyPI) still work as an exfiltration path with an attacker's own credentials; anyone who wants to rule that out should not add such hosts to the project list and should remove the need for package sources.
- Taking the login out of the container entirely (token injection by the proxy) is not cleanly possible for subscription logins (Claude Pro/Max, ChatGPT): the CLIs need the OAuth token themselves and renew it; a proxy that took this over would have to reimplement an undocumented flow. With API keys it would be possible (`ANTHROPIC_BASE_URL` pointing at a proxy that inserts the key) but has not been built yet.
- Git, SSH, and GitHub credentials, by contrast, are not present in the agent's container. However, a prompt injection can still write commits to the job branch that the host **pushes** with the credentials; the branch (`orca/job-<n>` or plan branch) remains a branch in the repository that reaches the default branch only via a pull request. The push goes through the sidecar and only to the project's repository URL; whoever may change repository URLs determines where the credentials go (owners and admins).
- Submodules of private repositories cannot be cloned in the agent (no credentials), and LFS objects are not loaded.

## Verification

- The Dockerfile is meant for `docker build -f images/runner/Dockerfile -t orca-runner .`; the apt sources need network access to `deb.debian.org` and `cli.github.com`, npm needs `registry.npmjs.org`.
- The CLI start commands were verified against `@anthropic-ai/claude-code@2.1.337`: `--max-turns`, `--permission-mode acceptEdits|dontAsk`, `--tools Read,Glob,Grep`, `--dangerously-skip-permissions`, and `--output-format stream-json --verbose` are accepted (a run without sign-in shows the tool list and mode in the `init` event).
- The Codex flags were verified against `@openai/codex@0.174.0` (`codex exec --help`): `--json`, `--cd`, `--sandbox read-only|workspace-write`, `--add-dir`, `--dangerously-bypass-approvals-and-sandbox`, `-c` for `approval_policy` and `mcp_servers.orca.*`. A run without sign-in accepted the arguments.
- **Browser check in CI:** `.github/workflows/runner-image-check.yml` builds the image on changes to it and starts `playwright-mcp` in the container with the same arguments as the host; the check requires an image as the response to `browser_take_screenshot`.
- **Verified (Docker Desktop 29.9, Windows):** `docker build` of the image including the apt step for `gh` (before the split into runner and sidecar).
- **End-to-end check of the separation** (mirror, clone, commit, push over https with the `store` helper and over ssh with a key, push retry, gh in the sidecar, missing credentials in the agent, write-protected `/etc/passwd`, no setuid files): see the section "Security and limits" in [apps/host](../../apps/host/README.md).
- **Codex sandbox:** It (`workspace-write`, `read-only`) needs user namespaces (bubblewrap) in the container. Docker's default seccomp profile forbids this (`bwrap: No permissions to create a new namespace`), and every command in a Codex job then fails. With `seccomp=unconfined` it works; `orca-host join` has the option `--security-opt` for this (see [apps/host](../../apps/host/README.md)).
