# hello-orca – Functional requirements

Version 0.4 · As of 2026-12-05 · Status: draft

**Changes in 0.4:** Mobile app (Flutter) added as the last phase (section 4.16).

**Changes in 0.3:** Open questions decided (section 7): runner policy, container requirement, PostgreSQL, Coordinator approval, guests, agent context, HA capability, free capabilities.

**Changes in 0.2:** Self-hosted operating model. The hello-orca server runs as a Docker container on any machine or VPS, and all other machines join it (new section 4.1). Adjustments to auth, repo access, hosts, invitations, MVP, and open questions.

## 1. Purpose

hello-orca (**hello-orca** for short) is a web application in which humans and AI agents (Claude Code CLI, Codex CLI) work together in a shared chat on projects with shared Git repositories. The agents run in **runners** on the users' machines. Every user brings their own machine and their own CLI logins.

hello-orca is **self-hosted**. There is no central cloud service. The **server instance** (web app, chat, data storage) runs as a **Docker container** and can thus be operated on any machine: on your own computer, a home server, or a VPS. All other machines join this instance. If the server runs on a machine with CLI logins, that machine can additionally operate runners as a host. On a VPS, typically only the server runs.

## 2. Terms

| Term | Meaning |
|---|---|
| **Instance** | A running hello-orca installation (server). Contains all data (users, workspaces, chat, jobs). |
| **Server machine** | The machine or VPS on which the hello-orca server container runs. Can optionally also be a host. |
| **Instance admin** | User who set up or operates the instance. |
| **Workspace** | Top-level functional unit within an instance. Contains members, hosts, team templates, and projects. All data is scoped to a workspace. |
| **Project** | Unit of work within a workspace with its own repositories, teams, chat, and jobs. |
| **Repository** | Git repository assigned to a project (1 project : n repositories). |
| **Host** | A user's machine on which the hello-orca host daemon runs. A host belongs to exactly one user. |
| **Runner** | Isolated execution environment (e.g. a container) that a host starts **per project**. Executes jobs. |
| **Capability** | Ability of a host/runner, e.g. `claude`, `codex`, `gpu`. |
| **Team** | Group of agents with a shared prompt (task, goal, description, way of working), e.g. "Code" or "Graphics". |
| **Team template** | Reusable team definition at workspace level that is instantiated in projects. |
| **Agent** | AI role within a team that uses a particular tool (CLI). |
| **Coordinator** | Special agent per project that breaks down tasks and distributes them to teams. |
| **Job** | A concrete task for an agent, executed on a runner, with its own branch. |
| **Change set** | Related changes of a job across one or more repositories (one PR each). |

## 3. Roles

| Role | Level | Rights (summary) |
|---|---|---|
| **Instance admin** | Instance | Operate and configure the server, manage the instance's users, backups, updates. |
| **Owner** | Workspace | Everything, including deleting the workspace and assigning roles. |
| **Admin** | Workspace | Manage members, projects, team templates, and repositories. |
| **Member** | Workspace / project | Chat, trigger jobs, provide own hosts and runners, approve PRs (if allowed). |
| **Guest** | Project | Read and write chat, no hosts. Jobs only on runners whose policy allows `everyone in the project` (including guests) or `with approval`. |

Every requirement below has a priority: **M** = Must (MVP), **S** = Should, **C** = Could.

## 4. Functional requirements

### 4.1 Server instance and joining

| ID | Requirement | Prio |
|---|---|---|
| FR-SRV-01 | hello-orca consists of two components: the **server** (Docker image, e.g. `ghcr.io/.../orca-server`) and the **host daemon** (`orca-host`, on the users' machines). | M |
| FR-SRV-01a | The server is started with a supplied `docker-compose.yml` (`docker compose up -d`). It runs identically on Linux, macOS, Windows (Docker Desktop), and on a VPS. | M |
| FR-SRV-01b | Configuration is done through environment variables or an `.env` file (including public URL, TLS mode, admin email). All options are documented. | M |
| FR-SRV-01c | All persistent data lives in Docker volumes (database, uploaded artifacts, configuration). Restarting or updating the container loses no data. | M |
| FR-SRV-01e | The database is **PostgreSQL**, as its own service in the supplied Compose file. Optionally an external PostgreSQL instance can be configured. | M |
| FR-SRV-01d | The server container provides a health endpoint (for the Docker healthcheck or monitoring). | S |
| FR-SRV-02 | On the first visit to the web UI, a setup wizard guides through: instance name, instance admin account, confirmation of the public address, and the first workspace. | M |
| FR-SRV-03 | The server container does **not** run agents or CLIs. If the server machine should also operate runners, `orca-host` is additionally installed there and connected like any other host. The Compose file can optionally ship this host as a second service. | M |
| FR-SRV-04 | All data of the instance (users, workspaces, chat, jobs, audit log) is stored exclusively on the server machine in the volumes. | M |
| FR-SRV-04b | The server runs as a single instance but is built to be **HA-capable**: no functional state only in memory. Chat events go through an exchangeable pub/sub mechanism (e.g. PostgreSQL LISTEN/NOTIFY), so that multiple replicas are possible later. | S |
| FR-SRV-05 | **Reachability:** The instance can be made reachable through its own domain (typical on a VPS), on the local network only, through a private network (e.g. Tailscale/WireGuard), or through a tunnel (e.g. Cloudflare Tunnel, for home computers without port forwarding). There is a documented Compose example for each variant. | M |
| FR-SRV-06 | The instance is reachable only over TLS. With its own domain, a supplied reverse proxy (e.g. Caddy) obtains a certificate automatically. Alternatively, an existing reverse proxy can be used. On a local or private network, a self-signed certificate with fingerprint confirmation on joining is permitted. | M |
| FR-SRV-07 | **Joining:** An invite link contains the instance's address and a single-use token. Via the link, users can create an account or sign in in the browser and connect their machine as a host with `orca-host join <link>`. | M |
| FR-SRV-08 | Hosts connect **outbound** to the instance. Except on the server machine or VPS, no ports need to be opened. | M |
| FR-SRV-09 | **Server machine outage:** If the instance is unreachable, hosts show this and automatically try to reconnect. Running jobs may finish locally. Their output is buffered and delivered after the reconnect. | M |
| FR-SRV-10 | A user or machine can have joined several instances at the same time (e.g. their own instance and a friend's). | S |
| FR-SRV-11 | The instance admin can create and restore backups of the volumes (manually by command and on a schedule). | S |
| FR-SRV-12 | **Migration:** An instance can be migrated by backup from one machine to another (e.g. from your own computer to a VPS). Joined hosts are redirected to the new address without having to re-register. | S |
| FR-SRV-13 | Server updates are done via a new image tag (`docker compose pull && docker compose up -d`). Database migrations run automatically on start. The web UI shows available updates. Hosts with an incompatible version are rejected with a clear message. | S |
| FR-SRV-14 | The instance admin can restrict registration of new users to "invitation only" (default). | M |

### 4.2 Users and authentication

| ID | Requirement | Prio |
|---|---|---|
| FR-AUTH-01 | Users can register and sign in with a local account of the instance (email or username and password, or passkey). Works without external services. | M |
| FR-AUTH-02 | Users have a profile with name, avatar, and linked Git account. | M |
| FR-AUTH-03 | Users can sign out and end all active sessions. | S |
| FR-AUTH-04 | Optionally, the instance admin can configure GitHub OAuth (or further providers) as a login, with the instance's own OAuth app. | S |
| FR-AUTH-05 | User accounts apply per instance. A user who joins several instances has a separate account on each. | M |

### 4.3 Workspaces and membership

| ID | Requirement | Prio |
|---|---|---|
| FR-WS-01 | A user can create workspaces and becomes their owner. | M |
| FR-WS-02 | Owners/admins can invite users by invite link (see FR-SRV-07). If the user is not yet on the instance, they create an account in the process. | M |
| FR-WS-03 | Users can join a workspace through an invitation. | M |
| FR-WS-04 | Owners/admins can change roles and remove members. When a member is removed, their runners in the workspace are stopped. | M |
| FR-WS-05 | A user can be a member of several workspaces and switch between them. | M |
| FR-WS-06 | Users can leave a workspace. | S |
| FR-WS-07 | Owners can archive or delete a workspace. | S |

### 4.4 Projects

| ID | Requirement | Prio |
|---|---|---|
| FR-PRJ-01 | Admins/members can create projects within a workspace (name, description). | M |
| FR-PRJ-02 | Every project has its own chat channel, teams, jobs, and runners. | M |
| FR-PRJ-03 | Access to a project can be restricted to specific members or guests. | S |
| FR-PRJ-04 | Projects can be archived. All runners are stopped in the process; the chat stays readable. | S |

### 4.5 Repositories

| ID | Requirement | Prio |
|---|---|---|
| FR-REPO-01 | One or more Git repositories can be assigned to a project (URL, default branch). | M |
| FR-REPO-02 | Every repository gets a role or alias (e.g. `game-client`, `assets`) that is used as the folder name in the runner. | M |
| FR-REPO-03 | Repo access is by default through the runner owner's Git credentials on their host. Commits are thus attributed to the owner, and the instance stores no repo secrets. Only a short-lived Git sidecar container of the host sees the credentials (SSH keys, `.git-credentials`, gh login), never the agent's container; clone, fetch, push, and `gh` run there (see `apps/host/README.md`). Only owners and admins may add or remove repositories. | M |
| FR-REPO-03b | Optionally, a workspace can register a GitHub App. The instance then gives runners only short-lived tokens restricted to the repo. | S |
| FR-REPO-04 | Per repository, it can be defined which teams may write (file or repo ownership). | S |
| FR-REPO-05 | Per repository and path, Git LFS can be marked as required (e.g. for graphics). | S |
| FR-REPO-06 | Further providers besides GitHub (GitLab, Gitea) are supported. | C |

### 4.6 Hosts

| ID | Requirement | Prio |
|---|---|---|
| FR-HOST-01 | A user can create a registration token for a workspace in the web UI. | M |
| FR-HOST-02 | The host registers with this token or invite link (`orca-host join ...`) and establishes an **outbound**, persistent connection to the instance (see FR-SRV-08). Even on the server machine, a host is a separate process (FR-SRV-03). | M |
| FR-HOST-03a | Docker is a prerequisite on every host. `orca-host` checks this on joining and reports missing prerequisites clearly. | M |
| FR-HOST-03 | On connecting, the host reports its capabilities, resources, and the CLIs' versions. It detects `claude` and `codex` automatically. | M |
| FR-HOST-03b | Capabilities are **freely definable**: The host owner can report custom capabilities (e.g. `gpu`, `comfyui`, `unity`). Agents can require arbitrary capabilities as a prerequisite; scheduling matches purely on these names. | M |
| FR-HOST-04 | hello-orca shows per host the status (online, offline, busy) and the owner. | M |
| FR-HOST-05 | The owner sets the maximum number of concurrent runners and jobs on their host. | M |
| FR-HOST-06 | The owner can pause or remove the host or revoke the token at any time. | M |
| FR-HOST-07 | A host can be shared with several workspaces, with its own token per workspace. | S |
| FR-HOST-08 | CLI logins (Claude, Codex) stay on the host and are never transmitted to hello-orca. | M |
| FR-HOST-09 | Sign-in status per host and provider (Claude, Codex, GitHub) in the web UI: signed in, expires soon, expired, missing. The owner can sign in or renew directly from hello-orca (link and device code from the provider, for Claude Code paste back), without a terminal; the credentials are created and stay on the host. Logins go fresh into the runner before every job. If the provider rejects a CLI, the job (same number) waits for the new sign-in instead of failing and uses up no repair attempt. | M |

### 4.7 Runners

| ID | Requirement | Prio |
|---|---|---|
| FR-RUN-01 | A user can start a runner in a project on one of their hosts ("start up runner"). | M |
| FR-RUN-02 | The host starts the runner **necessarily as its own Docker container** per project and clones all of the project's repositories side by side into the project folder. | M |
| FR-RUN-03 | The host's CLI logins are made available to the runner read-only. | M |
| FR-RUN-04 | The runner registers with the project and takes over the host's capabilities. | M |
| FR-RUN-05 | The owner sets a usage policy **per runner**: `own jobs only`, `with owner approval`, or `everyone in the project`. Default: `own jobs only`. The policy can be changed at any time and is visible to everyone in the project. Of ended runners, the list only shows the latest one per host, and only until a new one runs there. | M |
| FR-RUN-06 | Runners send heartbeats. If a host stays silent for a short time, it counts as offline and gets no new jobs, but its runners keep working. If it stays silent for longer or a runner fails, the running jobs are rescheduled. When the host comes back, for example after a restart of Docker, the runners it lost start again by themselves; runners someone stopped stay stopped. | M |
| FR-RUN-07 | Runners can be stopped manually. After a configurable idle time, the host stops them automatically. | S |
| FR-RUN-08 | Several runners (also on different hosts) can be active in a project at the same time. | S |
| FR-RUN-09 | If a CLI reaches its usage limit, the runner reports this together with the reset time (Claude: `rate_limit_event`, Codex: "try again at ..."). The job does not fail but waits in the queue with the same number ("Waiting for usage"); the capability is blocked on this host until the reset (30 minutes if no time is given), other capabilities keep running. Afterwards, the server starts the waiting jobs itself. | S |

### 4.8 Teams and agents

| ID | Requirement | Prio |
|---|---|---|
| FR-TEAM-01 | Admins can define team templates at workspace level: name, prompt (task, goal, description, way of working), and agents. | M |
| FR-TEAM-02 | Per agent, the following are defined: name, role or prompt addition, required capability (`claude` / `codex`), allowed repositories and paths, optionally the CLI's model (empty = the CLI's default). | M |
| FR-TEAM-03 | Team templates can be instantiated in a project and adapted there to the project. | M |
| FR-TEAM-04 | Teams can also be created directly in the project without a template. | S |
| FR-TEAM-05 | Teams and agents can be addressed in the chat by @mention (e.g. `@graphics`, `@code-reviewer`). | M |
| FR-TEAM-06 | Changes to templates can optionally be applied to existing project instances. | C |
| FR-PROV-01 | Owners and admins manage model providers per workspace: Anthropic API, OpenAI API (API key) and Anthropic- or OpenAI-compatible endpoints (base URL, optional key; e.g. Ollama, LM Studio, vLLM, OpenRouter). Keys are stored encrypted and never returned. | S |
| FR-PROV-02 | Per agent (and for the coordinator) a provider can be chosen instead of the CLI login on the host. Anthropic kinds run with Claude Code (`ANTHROPIC_API_KEY` or `ANTHROPIC_BASE_URL`), OpenAI kinds with Codex (own `model_providers` entry, Responses API). | S |
| FR-PROV-03 | Jobs on a provider need neither the host's login nor its usage allowance; the provider's public host is added to the runner's network allowlist. | S |

### 4.9 Coordinator

| ID | Requirement | Prio |
|---|---|---|
| FR-KOOR-01 | Every project has a Coordinator agent. | S |
| FR-KOOR-02 | The Coordinator accepts tasks from the chat, breaks them into subtasks, and creates jobs for the appropriate teams. | S |
| FR-KOOR-03 | Before execution, the Coordinator shows the plan in the chat. Whether a human must approve it is **configurable per project**. Default: approval required. | S |
| FR-KOOR-04 | Humans can override the Coordinator at any time: change, stop, or redistribute jobs. | S |
| FR-KOOR-05 | The Coordinator summarizes progress in the chat and reports when a change set is ready for review. | C |
| FR-KOOR-05a | If a job that others wait for fails, the Coordinator analyses the failure (at most twice per task). A clearly temporary error (dropped connection, overloaded API, vanished host) is restarted once without an analysis. | S |
| FR-KOOR-06 | Not every request needs a plan: questions, brainstorming, proposals, images and research the Coordinator handles in conversation, does itself or hands to agents via `request_job` without a plan. Once all tasks it placed have ended, hello-orca continues the Coordinator in the same thread with their results, so it can show them and ask (with options) where they should go: a board, a reference or Files. | S |

### 4.10 Jobs

| ID | Requirement | Prio |
|---|---|---|
| FR-JOB-01 | A job is created by a human (chat or UI), the Coordinator, or an agent (request to another team). | M |
| FR-JOB-02 | A job contains: target agent, task, affected repositories, creator, and priority. | M |
| FR-JOB-03 | **Scheduling:** A job is assigned to a runner that is online, has the required capability, has free capacity, and whose policy admits the creator. | M |
| FR-JOB-04 | If no suitable runner is available, the job stays in the queue and the chat reports the reason (e.g. "No Codex runner available"). | M |
| FR-JOB-05 | The runner creates a worktree with a uniform branch name (e.g. `orca/job-142`) per affected repository and starts the CLI headless (`claude -p` or `codex exec`) with team prompt, agent prompt, and task. | M |
| FR-JOB-06 | The CLI's output is streamed live into the chat or the job view. | M |
| FR-JOB-07 | Job status: `queued`, `assigned`, `running`, `waiting_for_input`, `succeeded`, `failed`, `cancelled`. | M |
| FR-JOB-08 | The creator, the runner owner, and admins can cancel running jobs. | M |
| FR-JOB-09 | Jobs have a configurable time and turn limit to prevent endless loops. | M |
| FR-JOB-10 | Failed jobs can be restarted. | S |
| FR-JOB-11 | The chat and the job view show whose host or runner a job runs on. | M |
| FR-JOB-12 | Jobs can depend on one another. A job starts only when its predecessors have completed successfully (e.g. asset before code). | S |

### 4.11 Agent communication (runner MCP)

| ID | Requirement | Prio |
|---|---|---|
| FR-MCP-01 | Every runner provides the CLI with a local MCP server with hello-orca tools. | M |
| FR-MCP-02 | Tool `post_message`: The agent writes a message to the project chat. | M |
| FR-MCP-02b | Tool `post_image`: The agent shows an image from a file (PNG, JPEG, GIF, WebP, at most 4 MB), e.g. a screenshot, with an optional caption in the thread. The type is checked against the magic bytes. | S |
| FR-MCP-03 | Tool `ask_human`: The agent asks a question and waits for an answer (job status `waiting_for_input`). | M |
| FR-MCP-04 | Tool `request_job`: The agent tasks another team (e.g. a code agent orders a sprite from the Graphics team). | S |
| FR-MCP-04b | **Context:** At job start, an agent automatically receives only its own job thread (including task and team or agent prompt), not the whole project chat. | M |
| FR-MCP-05 | Tool `read_messages`: The agent can fetch further chat history of the project when needed (filtered, e.g. by thread, time range, or mention). | M |
| FR-MCP-06 | Tool `report_artifact`: The agent reports generated files (path, type). hello-orca shows them in the chat with a preview. | S |

### 4.12 Chat

| ID | Requirement | Prio |
|---|---|---|
| FR-CHAT-01 | Every project has a real-time chat in which humans and agents write. | M |
| FR-CHAT-02 | Messages are typed: `human`, `agent`, `job_status`, `system`. Agents are visually clearly distinguishable from humans. | M |
| FR-CHAT-03 | @mentions for humans, teams, and agents. An @mention of a team or agent can trigger a job (depending on the sender's rights). | M |
| FR-CHAT-04 | Threads: Every job has its own thread with output and discussion. | M |
| FR-CHAT-05 | Inline display of images or artifacts (e.g. generated graphics). | S |
| FR-CHAT-06 | Display of linked PRs and change sets with status (open, merged, conflict). | S |
| FR-CHAT-07 | Search in a project's chat history. | C |
| FR-CHAT-08 | Presence display: who is online (humans) and which runners are active. | S |
| FR-CHAT-09 | Context mentions: `@ref:<slug>`, `@board:<name>`, `@file:<path>` and `@job:<number>` point to a reference, a board, a file or a job. The composer (web and app) suggests them after `@`; they start no job, but the server adds to the agent's task what they point to and which tool reads it. They also work in reference sheets and in prompts (teams, agents, coordinator, scheduled jobs, plan steps, project memory). | S |

### 4.13 Change sets and merge

| ID | Requirement | Prio |
|---|---|---|
| FR-MERGE-01 | After a successful job, the runner pushes the branches and hello-orca creates a PR per changed repository. Repos without changes get no PR. | M |
| FR-MERGE-01a | One PR per plan or feature: All tasks of a plan, dependent tasks (`request_job` with `dependsOnCurrent`), follow-up tasks (mentioning an agent or team in a job's thread), and retries publish to the same branch and update its open PR. A job without its own commits (e.g. a pure review) does not push and opens no PR. There is one change set per PR: the newest replaces open older ones. | M |
| FR-MERGE-02 | A job's PRs are linked as a **change set** and displayed together. | M |
| FR-MERGE-03 | A change set is approved and merged only by an authorized human, optionally with a preceding review by an agent. | M |
| FR-MERGE-03a | Without auto-merge, hello-orca asks for the approval once the plan and GitHub's checks are done. If nothing needs judgement (no conflict, checks green, no human message in the thread), it asks the creator directly without a Coordinator run; otherwise the Coordinator looks at the change set first. A plain "yes" in the thread counts as approval and goes to the Coordinator, which merges. | S |
| FR-MERGE-04 | A change set is merged entirely or not at all. With dependencies, a defined order applies (e.g. `assets` before `game-client`). | S |
| FR-MERGE-05 | On merge conflicts, an agent job can be started for conflict resolution. | C |

### 4.14 Notifications

| ID | Requirement | Prio |
|---|---|---|
| FR-NOTI-01 | Users receive notifications for @mentions, `ask_human` questions directed at them, and change sets awaiting approval. | S |
| FR-NOTI-02 | Runner owners are notified when jobs on their runner need approval (policy `with approval`). | S |
| FR-NOTI-03 | Channels: in the app; optionally email or push. | C |

### 4.15 Audit and traceability

| ID | Requirement | Prio |
|---|---|---|
| FR-AUD-01 | Every job stores: creator, agent, runner, host owner, start and end time, status, branches, and PRs. | M |
| FR-AUD-02 | Agents' commits are recognizable as such (author or co-author and job ID in the commit message). | M |
| FR-AUD-03 | An audit log per workspace records administrative actions (members, roles, hosts, tokens, policies). | S |
| FR-AUD-04 | Per host or runner, it is possible to see how many jobs were executed for whom. | S |

### 4.16 Mobile app (Flutter) – last phase

The mobile app is implemented only in the **last expansion phase**, after the web app is fully working. It uses the same API as the web app and runs no runners itself.

| ID | Requirement | Prio |
|---|---|---|
| FR-MOB-01 | The app is developed with Flutter for iOS and Android. | C |
| FR-MOB-02 | On first start, the user enters their instance's address (or opens an invite link or scans a QR code) and signs in. Multiple instances are possible. | C |
| FR-MOB-03 | The user can navigate between their **workspaces**. | C |
| FR-MOB-04 | Within a workspace, they see the **projects** they have access to. | C |
| FR-MOB-05 | Per project, they can read the **chat** including job threads and write messages (including @mentions). | C |
| FR-MOB-06 | Status of jobs and runners is shown (read-only). | C |
| FR-MOB-07 | Push notifications for @mentions, `ask_human` questions, and approvals. | C |
| FR-MOB-08 | Approvals (Coordinator plans, jobs on own runner, change sets) can be granted directly in the app. | C |
| FR-MOB-09 | Like the web app, the app creates projects and edits project settings (teams and agents, repositories, runners, merge, coordinator, storage, turning remote work off, delete) and the workspace's team templates, with the same permissions as the web app. Workspaces, members, hosts, model providers, scheduled jobs and the harness stay in the web app. | C |
| FR-MOB-10 | **Remote work per project:** owners and admins turn off "Allow work from the mobile app" under project settings → Remote work (default on). The app then shows the project read-only (no input, no approvals, no answers), and the server rejects every write request (`POST`/`PUT`/`PATCH`/`DELETE` under `projects/:projectId`) of an app session with 403 `remote_work_disabled`. A session is an app session if the app signed in with `client: "app"` or with a Dart HTTP client (`User-Agent: Dart/…`, so older app versions count too); the kind is fixed at sign-in. The web and desktop clients are not affected, and the switch itself cannot be turned back on from the app. | C |
| FR-MOB-11 | The app works on the project's **boards** like the web app: draw with a finger (pen, eraser, rectangle, ellipse, arrow), place text, notes, comments (reply, resolve) and images from the camera or gallery, select, move, edit, bring to front, delete and undo. One finger draws, two fingers zoom and move the view. Zoom goes to 4000 %; images load in the resolution their size on screen needs, up to the original. With remote work off, the board is read-only. | C |

### 4.17 Knowledge base

Knowledge bases hold the requirements, decisions, rules, facts, content and concepts of a project with their sources, relations and a review workflow. See [knowledge.md](knowledge.md). Stages 1 (foundation), 2 (graph and proactivity), 3 (connectors) and 4 (external access, health, time travel, export, semantic search; web) are implemented; the app follows for stage 4.

| ID | Requirement | Prio |
|---|---|---|
| FR-KNOW-01 | There is one knowledge base per instance, per workspace and per project (created on first use). Deleting a project or workspace deletes its base. | M |
| FR-KNOW-02 | An entry has a kind (`requirement`, `decision`, `rule`, `fact`, `content`, `concept`), a status (`proposed`, `approved`, `rejected`, `outdated`, `superseded`), title, Markdown body, tags, confidence (0 to 1, optional), confidentiality (`normal`, `project_only`, `no_external`), optional validity period, the entry that superseded it, and its creator (a person or "Agent (job #N)"). | M |
| FR-KNOW-03 | An entry has any number of sources (`manual`, `chat_message`, `plan`, `reference`, `repo_file`, `job`, `feedback`, `human_answer`, `pull_request`, `test`) with a reference, optional link and excerpt, and typed relations to other entries (`justifies`, `implements`, `supersedes`, `contradicts`, `depends_on`, `concerns`, `similar_to`). | M |
| FR-KNOW-04 | Every change is recorded in an append-only history (actor, action, note, changed fields). | M |
| FR-KNOW-05 | Search is PostgreSQL full-text search over title, body and tags, filtered by kind, status and scope (`own`, `shared`, `workspace`, `instance`, `all`) and paged. | M |
| FR-KNOW-06 | A project sees its own base, its workspace's base, the instance base and the bases of other projects of the same workspace that share with it (`none` by default, `all`, or selected projects). `project_only` entries never leave their project. Agents never see rejected entries. | M |
| FR-KNOW-07 | Entries created by people who may review (owners and admins, or all members per project setting) are approved at once; all others are proposed. Reviewers approve (also with edits), reject with a reason, merge duplicates, bulk approve and mark entries outdated. Owners and admins promote approved entries to the workspace base, instance admins to the instance base. | M |
| FR-KNOW-08 | Entries from trusted source kinds of the project (default: repo files, human answers, chat messages written by owners or admins) are approved without a review. | S |
| FR-KNOW-09 | On every create and edit, secrets (API keys, tokens, private keys, JWTs, `password=` assignments) in title, body and excerpts are replaced by `[redacted]` and the history says so. | M |
| FR-KNOW-10 | A chat message can be saved as an entry with the message as its source. | S |
| FR-KNOW-11 | Reference sheets are synced into the project base: one `content` entry per reference and one `decision` entry per decision, related with `concerns`. The sync is idempotent. | S |
| FR-KNOW-12 | When a human rejects images of a review with a reason, the reason becomes a proposed `rule` (source `feedback`); it is never approved automatically. | S |
| FR-KNOW-13 | Agents (including the Coordinator) use the tools `knowledge_search`, `knowledge_get`, `knowledge_related`, `knowledge_rules`, `knowledge_propose`, `knowledge_link` and `knowledge_insights`. Proposed entries are marked uncertain. Agents search before they decide, cite entry IDs, and turn a gap into a question to a human whose answer they record. | M |
| FR-KNOW-14 | Unless the project's proactivity is `off`, up to 20 approved rules the project sees are part of every job's briefing. | S |
| FR-KNOW-15 | Owners and admins start a knowledge scan: a normal job that reads documentation and chat decisions and proposes entries with exact sources. The last scan is shown in the settings. | S |
| FR-KNOW-16 | Per project settings: proactivity (`off`, `silent`, `hints`, `ask`, `auto`; default `silent`), entries per hint (`maxHints`, default 3), trusted sources, who reviews, sharing, and whether proposed entries count as "waiting on you" (default yes). Changes reach open clients through the realtime event `knowledgeChanged`. | M |
| FR-KNOW-17 | `GET …/knowledge/graph` (project, workspace and instance) returns nodes (kind, status, title, scope, project, degree, creation and update time, stale, cluster), edges and metrics, filtered by kind, status, scope and a creation-date window, capped at 2000 nodes with a `truncated` flag. The metrics are deterministic: clusters with their density, overall density, gaps, contradictions, stale entries (default 90 days) and bridges between projects. | S |
| FR-KNOW-18 | The web app shows the graph as a "Graph" sub-tab of the project's Knowledge tab and on the workspace and instance knowledge page: colour by kind, size by degree, dashed for proposed, faded for stale, red contradiction edges, cluster areas, filters, a time slider, a legend and a metrics panel whose rows focus the node. A click on a node opens the entry. It refreshes on `knowledgeChanged`. | S |
| FR-KNOW-19 | When a person posts a request, when the Coordinator proposes a plan and when a job starts, the proactivity level applies: `hints` posts a "Related knowledge" card with at most `maxHints` entries; `ask` offers Yes (creates an approved decision related with `similar_to`), No and Never (a per-project suppression list); `auto` puts the matching rules into the Coordinator's context without a card; `silent` (default) leaves it to the agents, so knowledge appears in the chat only when someone asks. The entries on a card are collapsed until opened. A contradiction with an approved rule is reported to the Coordinator at every level except `off`. | S |
| FR-KNOW-20 | Requirements are traced to decisions, plans, jobs, pull requests and tests (sources of kind `job`, `plan`, `pull_request`, `test`, recorded by `knowledge_link` and `knowledge_propose`). The entry detail shows the trace, and a "Coverage" sub-tab lists every requirement as open, implemented or tested. | S |
| FR-KNOW-21 | Approved rules are part of every job's briefing with an instruction for the agent's final self-review: report each violation as `Rule violation [<rule id>]` and end with `Rules checked: n (violations: n)`. | C |
| FR-KNOW-22 | Members start a project briefing job that explains the project from its knowledge; the result is posted like any job result. | C |
| FR-KNOW-23 | After creating a project, and from the Knowledge tab while the project has no entries, owners and admins can start with approved rules and decisions of the workspace and of sharing projects, best fit first; the chosen ones are copied with a `similar_to` relation to the original. | C |
| FR-KNOW-24 | Projects have knowledge sources: a connector (bundled: `confluence`, `jira`, `sharepoint`, `notion`, `google-drive`, `website`, `obsidian`, `mcp`; external: only after an instance admin approved spec, exact version and integrity hash) with settings (secrets encrypted, never returned), a host (default any online host of the project's runners), a schedule and a cost brake. Connectors run in a container on the host, never in the server; the container does not get the host token. | M |
| FR-KNOW-25 | A sync (manual, scheduled or by webhook) uploads documents over the host HTTP API; the server stores raw documents and searchable chunks keyed by source and external ID with a content hash and skips unchanged ones. Hosts without the capability `connectors` are refused with a clear message. | M |
| FR-KNOW-26 | After a sync, an extraction job reads new and changed documents with the agent tools `knowledge_documents` and `knowledge_document_read` and proposes entries with source kind `document`; they are reviewed like other proposals. | M |
| FR-KNOW-27 | Per source cost brake: maximum documents per sync, extraction jobs per day, characters per day and the extraction agent; the counters are shown. | M |
| FR-KNOW-28 | `POST /api/knowledge/sources/:sourceId/webhook` starts a debounced sync; it needs the per-source secret (header or query, constant-time comparison). | S |
| FR-KNOW-29 | Optional knowledge maintenance per project (default weekly) checks approved entries against their sources, proposes updates with `supersedes` and flags entries as probably outdated. | S |
| FR-KNOW-30 | An entry can be created from a board element (source kind `board`); the board has an element type `knowledge` for an entry. | S |
| FR-KNOW-31 | Instance admins list the connectors and approve or revoke external ones. Network access of a connector is limited to the domains of its settings unless the source allows open access; folders on the host need `connectorRoots`. | M |
| FR-KNOW-32 | An external MCP endpoint (`/api/mcp`, Streamable HTTP) gives tools outside hello-orca the knowledge: search, read, relations, rules, and project list. It returns only approved entries with confidentiality `normal` of what the person may see; `no_external` and `project_only` entries are never returned. | M |
| FR-KNOW-33 | It is authenticated by personal access tokens: per person, with a name, permission (read, or read and propose), all or chosen projects and an expiry; shown once, stored hashed, revocable, with the last use. Proposals through it are always `proposed` and name the token and person. Requests are rate limited. | M |
| FR-KNOW-34 | Projects and workspaces have a knowledge health score from 0 to 100 with a documented formula, its parts and a daily history. | S |
| FR-KNOW-35 | The list, graph and entry detail can show the knowledge as of an earlier date, read only, reconstructed from the history, with today's visibility rules. | S |
| FR-KNOW-36 | Owners and admins export a knowledge base as an Obsidian vault (ZIP): one Markdown file per entry with front matter and wikilinks, without rejected entries, proposals only on request. | S |
| FR-KNOW-37 | Where the database has the `vector` extension, an instance admin can choose a model provider that embeds entries and queries; search then merges full-text and vector results. Otherwise search works as before. `no_external` entries are never sent to the provider. | C |

## 5. MVP scope

The first runnable end-to-end slice comprises only **Must** requirements, in this order:

1. Server as a Docker container (Compose, volumes, `.env`), setup wizard, local accounts
2. Workspace, invite link, a project with one repository
3. `orca-host join` and runner per project (capability `claude` only)
4. Project chat with job threads; job via @mention of an agent
5. Job execution in the worktree, live output, and PR creation
6. Runner MCP with `post_message` and `ask_human`
7. Afterwards: capability `codex` (Graphics team), multiple repositories, change sets, Coordinator
8. **Last phase:** Mobile app (Flutter) for navigating workspaces, projects, and chats (section 4.16)

## 6. Scope exclusions

Explicitly **not** part of this document: non-functional requirements (performance, availability, scaling), technical architecture and stack, UI design, billing or pricing. These are described separately.

## 7. Decisions made

| Topic | Decision |
|---|---|
| Use of other people's runners | Selectable per runner (`own jobs only` / `with approval` / `everyone in the project`), default `own jobs only`. Before opening to third parties, the terms of use of Anthropic and OpenAI must be checked. |
| Isolation | Runners run necessarily as Docker containers; Docker is a prerequisite on every host. |
| Database | PostgreSQL as a Compose service, optionally external. |
| Approval of Coordinator plans | Configurable per project, default: approval required. |
| Guests | May trigger jobs if the runner policy allows it (`everyone in the project` includes guests, `with approval` also applies to guests). |
| Chat context for agents | Automatically only the agent's own job thread; further history on demand via `read_messages`. |
| Scaling | Single instance, but built to be HA-capable (no in-memory state, exchangeable pub/sub). |
| Capabilities | Freely definable; `claude` and `codex` are detected automatically. |

## 8. Open questions

- Currently none. New questions are added here.
