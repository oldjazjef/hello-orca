# hello-orca

hello-orca is a self-hosted web app where people and AI agents (Claude Code CLI, Codex CLI) work together in a shared chat on projects with shared Git repositories, individually or in teams.

**Website:** [oldjazjef.github.io/hello-orca](https://oldjazjef.github.io/hello-orca/) (source in [site/](site/README.md))

> **Built with AI.** hello-orca is developed almost entirely by AI coding agents (Claude), directed and reviewed by its maintainer.

## Features

- **Chat as control center:** One real-time chat per project with @mentions for teams and agents, threads, file and image uploads, and live updates. Without an @, the Coordinator answers.
- **Teams and agents:** Team templates in the workspace, teams with agents in the project. Each agent has a capability (`claude`, `codex`), its own model, a permission mode (`Read only` to `Allow everything`), and a role.
- **Coordinator and plans:** The Coordinator breaks larger tasks into a plan with subtasks and dependencies. By default, plans need a human's approval and can be edited beforehand.
- **Jobs:** Queue with queue reason, parallel jobs per project (an answered question or review waits for a free slot before the work continues), live output in the job thread, time and turn limits, cancel and retry. If an agent reaches its usage limit, the job waits and continues afterwards.
- **Change sets and merge:** One pull request per changed repository for each job. Approval and merge by authorized humans, merge order, conflict jobs, and optional "Auto-merge" after green checks.
- **Harness as plugins:** What an agent may and can do in the runner is made up of eleven plugins, which are switched on and off and configured per project under Settings → Harness: Files, Board, runner browser, custom MCP servers, variables and secrets, pre-PR check command, resume session, project memory, usage and costs, network allowlist, sandbox limits. See [docs/harness.md](docs/harness.md).
- **Schedules:** Recurring jobs per project (daily, weekdays, weekly, monthly, every N minutes/hours or cron, in a chosen time zone) with overlap protection, catch-up after downtime and an automatic pause after repeated failures. They show up in the jobs flow and the Runs sidebar; the Coordinator may manage them if the project allows it. See [docs/schedules.md](docs/schedules.md).
- **References for consistent work:** Style guides, brands, characters, places or templates in Files (reference files, fixed rules, palette, prompt template). Every job is told which exist, agents read them with `read_reference` before working, and a review card lets a human approve or reject each result next to the reference. See [docs/references.md](docs/references.md).
- **Knowledge base:** Requirements, decisions, rules, facts and concepts with sources, relations and a review workflow, per instance, workspace and project; full-text search; agents search and propose through MCP tools, and projects share knowledge only if they choose to. See [docs/knowledge.md](docs/knowledge.md).
- **Hosts and sign-ins:** Your own machines connect outbound. The Claude, Codex, and GitHub logins can be renewed directly in hello-orca; the credentials stay on the host.
- **Accounts and roles:** Local accounts, workspaces with Owner, Admin, and Member, invite links as the only way to register, audit log, server status for admins. Projects can be deleted permanently.
- **Clients:** Angular web app (served by the server), desktop app for Windows and macOS (Electron), and mobile app (Flutter, Android APK in the release).
- **Command line:** `hello-orca` puts together a team of Claude and Codex agents and delegates work to it, on its own machine without a server or against a running instance; an agent such as Claude Code can use it to coordinate. See [apps/cli](apps/cli/README.md).
- **Languages:** The client apps (web, desktop, mobile) support English and German; see [docs/translations.md](docs/translations.md).

Still open: push notifications and QR scan in the mobile app, an iOS build, and a thorough run with all real sign-ins (see [apps/mobile](apps/mobile/README.md) and [images/runner](images/runner/README.md)). The architecture below describes the target picture from [docs/functional-requirements.md](docs/functional-requirements.md).

## Screenshots

The images show a demo instance with made-up data (workspace "Nordlicht Studio", project "Weather app").

**Overview:** Projects, hosts with load, and team templates.

![Workspace overview](docs/screenshots/uebersicht.png)

**Project chat with plan:** The Coordinator presents a plan; the subtasks run as jobs with dependencies.

![Project chat with the Coordinator's plan](docs/screenshots/chat-plan.png)

**Job thread:** Live output, branch, model, and host of a running job.

![Job thread with live output](docs/screenshots/job-thread.png)

**Change set:** Pull request with check status, approval, and merge by a human.

![Change set awaiting approval](docs/screenshots/change-set.png)

**Board:** Shared whiteboard next to the chat.

![Board with note, shape, and comment](docs/screenshots/board.png)

**Hosts:** Your own machines and the agents' sign-ins.

![Hosts and agent sign-ins](docs/screenshots/hosts.png)


## Concept

**Self-hosted, no central cloud service.** A hello-orca *instance* runs as a Docker Compose stack on any machine: your own computer, a home server, or a VPS. All data lives there (users, workspaces, chat, jobs, audit log).

**Everyone brings their own machine.** The agents do not run on the server but on the users' machines. There the `orca-host` daemon runs and connects **outbound** to the instance (no open ports needed). The CLI logins for Claude and Codex stay on the host and are never transmitted to hello-orca.

**One runner per project.** For a project, the host starts a *runner*, always as its own Docker container. The runner clones all of the project's repositories (from a mirror created by a short-lived Git sidecar container using the host's Git credentials), gets only the CLI logins mounted read-only, and executes jobs. The agent never sees Git, SSH, or GitHub credentials; push and `gh` run in the sidecar. The owner sets by policy who may use their runner (`own jobs only`, `with approval`, `everyone in the project`).

**Chat as control center.** Every project has a real-time chat. An @mention of a team or an agent creates a *job*. An optional *Coordinator* agent breaks larger tasks down and distributes them to teams. Every job has its own thread with live output.

**Flow of a job:**

1. A human, the Coordinator, or another agent creates a job.
2. The server schedules it onto a runner that is online, has the required capability (`claude`, `codex`, `gpu`, ...), has free capacity, and whose policy admits the creator.
3. The runner creates a worktree per repository with branch `orca/job-<id>` and starts the CLI headless (`claude -p` or `codex exec`).
4. The output is streamed live into the chat. Through a local MCP server, the agent can write to the chat (`post_message`), ask humans (`ask_human`), read history (`read_messages`), or task other teams (`request_job`).
5. On success, the runner pushes the branches, hello-orca creates a PR per changed repository and groups them into a *change set*. Only an authorized human merges.

## System architecture

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        Browser["Browser<br/>apps/web (Angular)"]
        Mobile["Mobile app<br/>apps/mobile (Flutter)"]
    end

    subgraph Instanz["hello-orca instance (docker-compose.yml)"]
        Caddy["Caddy<br/>Reverse proxy + TLS<br/>:80 / :443"]
        Server["hello-orca server<br/>apps/server (NestJS)<br/>Chat · API · Scheduling · Host connections"]
        PG[("PostgreSQL 17<br/>Data + pub/sub<br/>(LISTEN/NOTIFY)")]
        Vol[("Volume orca-data<br/>Project files")]
    end

    subgraph Host["A user's machine"]
        Daemon["orca-host daemon<br/>apps/host"]
        Logins[["CLI logins<br/>Claude / Codex"]]
        GitCreds[["Git credentials"]]
        Sidecar["Git sidecar<br/>short-lived, orca-git"]
        subgraph Runner["Runner container per project<br/>images/runner"]
            CLI["Claude Code CLI<br/>Codex CLI"]
            MCP["hello-orca MCP server<br/>post_message · ask_human<br/>read_messages · request_job<br/>list_files · read_file · write_file"]
            WT["Worktrees<br/>Branch orca/job-&lt;id&gt;"]
        end
    end

    Git[("Git provider<br/>GitHub etc.")]
    Proto{{"packages/protocol<br/>Zod schemas"}}

    Browser -- "HTTPS / WebSocket" --> Caddy
    Mobile -- "HTTPS / WebSocket" --> Caddy
    Caddy -- "reverse_proxy :3000" --> Server
    Server --> PG
    Server --> Vol

    Daemon -- "outbound, persistent connection<br/>Capabilities, heartbeats, jobs, output" --> Caddy
    Daemon -- "starts / stops" --> Runner
    Logins -. "mounted read-only" .-> CLI
    GitCreds -.-> Sidecar
    Sidecar -. "Mirror (volume)" .-> WT
    CLI <--> MCP
    CLI --> WT
    MCP -- "Chat tools via host" --> Daemon
    WT -- "clone / push" --> Git
    Server -- "PRs, change sets" --> Git

    Proto -. "shared types" .- Server
    Proto -. "shared types" .- Daemon
    Proto -. "shared types" .- MCP
```

Key principles from the requirements:

- The server container does **not** run agents. If the server machine should also run runners, a regular `orca-host` runs there as well.
- No functional state only in memory, so the server can later run with multiple replicas.
- If the instance goes down, jobs finish locally, the output is buffered and delivered after reconnect.

## Stack

TypeScript throughout, pnpm workspaces (no Nx or Turborepo), Node 22.

| Part | Technology |
|---|---|
| Server | NestJS |
| Web | Angular, build served by the server |
| Host | Node, later single binary via Bun |
| Protocol | Zod schemas in `@orca/protocol` |
| Database | PostgreSQL 17 |
| Reverse proxy | Caddy 2 (automatic TLS) |
| Runner | Docker image based on `node:22-bookworm-slim` with git and git-lfs |
| Mobile | Flutter (not part of the pnpm workspace) |

## Structure

```
hello-orca/
├── apps/
│   ├── server/      NestJS server: chat, host connections, API
│   ├── web/         Angular frontend (build served by the server)
│   ├── host/        orca-host daemon: connects to the instance, starts runners
│   ├── cli/         hello-orca command line: model team and delegation, with or without a server
│   ├── desktop/     hello-orca Desktop: Windows/macOS app (Electron) wrapping the server
│   ├── runner-mcp/  hello-orca MCP server in the runner: tools for agents (stdio)
│   └── mobile/      Flutter app (last phase): workspaces, projects, chats, approvals
├── packages/
│   └── protocol/    Shared Zod schemas for server, host, and runner
├── images/
│   └── runner/      Container image for the agents
├── docker/          Dockerfile for the server and Caddyfile
├── docs/            Functional requirements
├── docker-compose.yml
└── .env.example     Template for the environment variables
```

## Quick start

```bash
cp .env.example .env     # adjust values (public URL, Postgres access, admin email)
docker compose up -d     # starts server, postgres, and caddy
```

A setup wizard in the browser then guides you through the setup. Members invite further users by invite link; they connect their own machines under "Hosts" in the workspace with the one command shown there (see [apps/host](apps/host/README.md)).

Development:

```bash
pnpm install
pnpm build
```

The runner image is built from the repository root because the hello-orca MCP server comes from the workspace:

```bash
docker build -f images/runner/Dockerfile -t orca-runner .
```

## Server from the release (without the repository)

The server images are public on GHCR (`ghcr.io/oldjazjef/orca-server`, `orca-host`, `orca-runner`; amd64 and arm64), so installing needs no checkout, no GitHub account and no token. One command each, any Docker engine (Docker Desktop, Rancher Desktop with dockerd, OrbStack, Colima, Podman):

- **Linux:** `curl -fsSL https://github.com/oldjazjef/hello-orca/releases/latest/download/orca-server-install.sh | sudo bash` (installs Docker if needed, asks for the address and sets up the systemd service `orca-server.service`; options after `sudo bash -s --`, e.g. `--url orca.example.com --tls auto`).
- **macOS:** the same command with `| bash` instead of `| sudo bash` (needs a running Docker engine; starts the server at login with a LaunchAgent), or the desktop app (**hello-orca → Local server...**).
- **Windows (PowerShell):** `irm https://raw.githubusercontent.com/oldjazjef/hello-orca/main/deploy/server/install.ps1 | iex` downloads and starts `Orca-Server-Setup-<version>.exe` (it checks the Docker engine and offers Docker Desktop via winget if none is present). The setup can also be downloaded from the release by hand; it is not signed yet, so SmartScreen warns there: **More info** → **Run anyway**.
- **Manual:** unpack `orca-server-<version>.zip`, then `./orca-server.sh install --start` (on Windows `.\orca-server.ps1 install -Start`).

Update: `orca-server update` (newest release: new bundle files, pulls the image, restarts; `update <x.y.z>` for a specific version). Without internet access the images are also attached to every release as files (`orca-server-image-<version>.tar.gz`, `orca-host-images-<version>.tar.gz`, amd64): `--image-file <path>` or `update <path>`.

Hosts (the machines where the agents run) are connected with one command as well: the web app shows it under **Hosts → Create join command**, for Windows (PowerShell) and for Linux/macOS; it pulls `orca-host` and `orca-runner`, joins and starts the daemon.

Guide (installers, commands, update, backup, image file, host on Windows): [deploy/server/README.md](deploy/server/README.md).

## Server with Coolify (VPS)

Coolify builds the server directly from this repository (`docker-compose.coolify.yml`, without Caddy; Coolify handles HTTPS). Host and runner stay on your own PC. Guide: [deploy/coolify/README.md](deploy/coolify/README.md).

## Desktop app

For Windows and macOS there is the desktop app [hello-orca Desktop](apps/desktop/README.md). It is a thin shell: it opens the address of a hello-orca server (for the local Docker stack `http://localhost`) in its own window. On request, the app can also set up and start a local hello-orca server with Docker (**hello-orca → Local server...**). The installer `Orca-Setup-<version>.exe` (Windows) and the disk image `Orca-<version>-universal.dmg` (macOS 12 or later, Apple silicon and Intel) are attached to every GitHub release; you start the release under **Actions → Release**. The app is not signed yet, so Windows SmartScreen warns on first start, and macOS asks once under **System Settings → Privacy & Security → Open Anyway**.

## Terms

| Term | Meaning |
|---|---|
| Instance | A running hello-orca installation (server + database). |
| Workspace | Top-level unit with members, hosts, team templates, and projects. |
| Project | Unit of work with its own repositories, teams, chat, and jobs. |
| Host | A user's machine running `orca-host`. |
| Runner | Docker container per project on a host, executes jobs. |
| Team / Agent | Group of AI roles with a shared prompt; an agent uses one CLI. |
| Coordinator | Agent that breaks down tasks and distributes them to teams. |
| Job | A concrete task for an agent, with its own branch. |
| Change set | Related PRs of a job across multiple repositories. |

Details and priorities are in [docs/functional-requirements.md](docs/functional-requirements.md).

## Security

Please do not report security vulnerabilities as a public issue, but confidentially: see [SECURITY.md](SECURITY.md).

## License

hello-orca is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).

- **Allowed:** using, trying out, modifying, and sharing hello-orca for personal purposes, learning, research, hobby projects, and for non-profit organizations, schools, and public authorities.
- **Not allowed:** using hello-orca for commercial purposes, that is, to make money with it, for example as a paid service, in a product that is sold, or in the operation of a company.
- Anyone who passes hello-orca on must include the license and the "Required Notice" line from [LICENSE](LICENSE).

This makes hello-orca *source-available*: the source code is openly viewable, but the license is not an OSI-approved open-source license. For commercial use, please get in touch via GitHub.

Third-party dependencies (npm, Dart, and Docker packages) keep their own licenses; their notices continue to apply.
