# @orca/server

hello-orca's backend (NestJS 12, ESM, TypeScript strict): chat, connections to the hosts, and API.
Current scope: typed configuration, PostgreSQL connection (Drizzle ORM, postgres.js), automatic migrations on start, health endpoint, local accounts with cookie sessions, the setup wizard for the initial setup, workspaces with roles, invite links, projects with Git repositories, an audit log, as well as hosts and runners (joining by token, WebSocket connection of the hosts, runner per project) and the agents' tools (`post_message`, `ask_human`, `read_messages`; questions to humans with the answer in the thread).

## Running locally

Requirements: Node 22, pnpm 9, a PostgreSQL database (e.g. `docker compose up -d postgres` from the repo root, then replace `postgres` in the URL with `localhost`; for this, port 5432 must be published or a local Postgres must exist).

```bash
pnpm install
export DATABASE_URL=postgres://orca:change-me@localhost:5432/orca
pnpm --filter @orca/server build
pnpm --filter @orca/server start      # listens on http://localhost:3000
curl http://localhost:3000/api/health
```

On start, pending migrations from `apps/server/drizzle/` are run automatically (FR-SRV-13) before the server accepts connections. With an invalid configuration, the start aborts with a list of the faulty variables.

## Environment variables

The variables are validated once at start with Zod (`src/config/env.ts`). Empty values count as unset.

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `DATABASE_URL` | yes | – | PostgreSQL URL (`postgres://` or `postgresql://`) |
| `PORT` | no | `3000` | HTTP port |
| `ORCA_PUBLIC_URL` | no | `localhost` | Public address of the instance (also used by Caddy) |
| `ORCA_TLS_MODE` | no | `auto` | `auto`, `internal`, or `off` |
| `ORCA_ADMIN_EMAIL` | no | – | Email address of the instance admin |
| `NODE_ENV` | no | `development` | `development`, `production`, or `test`; only in `production` does the session cookie get the `Secure` attribute |
| `ORCA_LOGIN_RATE_LIMIT` | no | `10` | allowed login attempts per IP and minute |
| `ORCA_HOST_HEARTBEAT_INTERVAL_MS` | no | `15000` | Heartbeat interval the server tells the hosts in `welcome` (at least 50) |
| `ORCA_HOST_OFFLINE_TIMEOUT_MS` | no | `45000` | without a heartbeat in this time, a host counts as offline and gets no new jobs (at least 50). After a standstill of the server itself (computer asleep), hosts get this time once more |
| `ORCA_HOST_RELEASE_TIMEOUT_MS` | no | `600000` | without a heartbeat in this time, the runners of a host count as stopped and their running jobs are rescheduled. Until then they keep working and the host delivers their messages after reconnecting (at least 50, never shorter than the offline timeout) |
| `ORCA_HOST_SWEEP_INTERVAL_MS` | no | `5000` | Interval of the offline check (at least 50) |
| `ORCA_JOB_TIMEOUT_MS` | no | `3600000` | Time limit per job, adopted when the job is created (60000 to 86400000) |
| `ORCA_JOB_MAX_TURNS` | no | `100` | Turn limit per job, sent to the host in `assignJob` (1 to 1000). An agent whose CLI stops at the limit (Claude) gets one continuation in the same session to wrap up and commit its work |
| `ORCA_JOB_WATCHDOG_GRACE_MS` | no | `60000` | Grace period after the time limit before a job without a result counts as failed (at least 0) |
| `ORCA_JOB_WATCHDOG_INTERVAL_MS` | no | `5000` | Interval of the time limit check (at least 50) |
| `ORCA_USAGE_LIMIT_FALLBACK_MS` | no | `1800000` | Wait time of a job when the CLI reports its usage limit without naming the reset (at least 1000) |
| `ORCA_AUTO_MERGE_INTERVAL_MS` | no | `30000` | Interval at which hello-orca re-queries change sets with auto-merge that are waiting for checks, and change sets without auto-merge whose mergeability GitHub has not reported yet (at least 50) |
| `ORCA_DATA_DIR` | no | `apps/server/data` (image: `/data`, volume `orca-data`) | Folder for the server's files; Files lives under `files/<project>/` |
| `ORCA_FILE_MAX_BYTES` | no | `26214400` (25 MiB) | largest file in a project's Files |
| `ORCA_UPDATE_CHECK` | no | `on` (`off` in tests) | Update notice for instance admins: the server reads the latest release from the public GitHub API every few hours and shows a newer one on the server status page. `off` switches it off. Nothing about the instance is sent. |
| `ORCA_UPDATE_REPOSITORY` | no | `oldjazjef/hello-orca` | Repository (`owner/name`) whose releases the update check reads, e.g. for a fork |
| `ORCA_UPDATE_CHECK_INTERVAL_MS` | no | `21600000` (6 h) | Interval of the update check |
| `ORCA_BUILD_VERSION` | no | set in the image | Version baked into the Docker image; wins over `ORCA_VERSION` (which `.env` may set to an image tag such as `latest`) for the server status and the update notice |
| `ORCA_PROJECT_FILES_MAX_BYTES` | no | `2147483648` (2 GiB) | Upper limit for all files in a project's Files |

## Scripts

| Script | Description |
|---|---|
| `build` | builds `@orca/protocol` and compiles the server to `dist/` |
| `dev` | watch build (`tsc --watch`) and `node --watch dist/main.js`, loads `../../.env` if present |
| `start` | starts `node dist/main.js` |
| `typecheck` | `tsc --noEmit` including tests and configuration files |
| `lint` | ESLint (typescript-eslint, `strictTypeChecked`) |
| `test` | Vitest: unit tests (configuration, Zod schemas including the host protocol, password hashing) always; the e2e tests (health, setup, login, sessions, rate limit, invitations, workspaces and roles, projects and repositories, audit, hosts and runners including WebSocket) only with `DATABASE_URL`. They **empty all tables** (including `users`, `sessions`, `workspaces`, `invitations`, `projects`, `audit_log`): use a dedicated test database, e.g. `createdb orca_test` and `DATABASE_URL=postgres://orca:...@localhost:5432/orca_test` |
| `db:generate` | after schema changes in `src/db/schema.ts`, generates a new SQL migration in `drizzle/` (check it in) |

## Layout

```
src/
├── main.ts            Start: load config, migrations, listen
├── app.ts             createApp(): global prefix `api`, shutdown hooks, proxy trust
├── config/            Zod schema, `AppConfig` type, provider (`@Inject(CONFIG)`)
├── db/                Drizzle schema, DatabaseModule (`@Inject(DATABASE)`)
├── common/            `ZodBody(schema)` (body validation with schemas from @orca/protocol), `JsonOnlyGuard`
├── auth/              Login/logout/me, sessions, Argon2id, global `AuthGuard`, `@Public()`, `@CurrentUser()`
├── setup/             Setup wizard: GET /api/setup/status, POST /api/setup
├── workspaces/        Workspaces, members, and roles; `WorkspaceAccessGuard` with `@RequireRole()` and `@Membership()`
├── invitations/       Manage and accept invite links (public)
├── projects/          Projects and repositories
├── hosts/             Hosts (joining, management), runner per project, hosts' WebSocket gateway
├── agent-tools/       The agents' tools: answer `agentRequest`, answer and close questions
├── audit/             Audit log per workspace (`AuditService.record` in the change's transaction)
└── health/            GET /api/health (Terminus, DB ping)
drizzle/               generated SQL migrations
```

`GET /api/health` responds with 200 if `SELECT 1` succeeds, otherwise 503. The response format is defined as `HealthResponse` in `@orca/protocol`.

## Accounts, sessions, and setup

| Endpoint | Access | Description |
|---|---|---|
| `GET /api/setup/status` | public | `{ "setupRequired": boolean }` |
| `POST /api/setup` | public, once | creates instance settings, admin (`is_instance_admin`), first workspace (admin as `owner`) and signs the admin in. Runs in a transaction with an advisory lock; parallel calls cannot create a second setup. Always `409` afterwards. |
| `POST /api/auth/login` | public | email and password, sets the session cookie; limited per IP (`429`) |
| `POST /api/auth/logout` | signed in | ends the current session |
| `POST /api/auth/logout-all` | signed in | ends all of the user's sessions (FR-AUTH-03) |
| `GET /api/auth/me` | signed in | profile of the signed-in user |
| `GET /api/workspaces` | signed in | the user's workspaces with role |

- **Passwords:** Argon2id (`@node-rs/argon2`, 19 MiB, 2 passes, 1 thread), at least 10 characters. On login with an unknown email, hashing still happens so that the response time reveals nothing.
- **Sessions:** 32 random bytes as the token in the cookie `orca_session` (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in `production`). Only the token's SHA-256 is stored in the database. A session expires after 30 days; on activity (at most every 5 minutes), `last_seen_at` and the expiry date are extended and the cookie is renewed.
- **Authorization:** A global `AuthGuard` requires a valid session for every endpoint unless it is marked `@Public()`. `@CurrentUser()` provides the user, typed.
- **Validation:** Every request body is checked with `@ZodBody(Schema)` against a schema from `@orca/protocol` (`400` with an `issues` list). The web app parses every response with the matching schema.
- **Registration:** The mode `invite_only` (default, `instance_settings.registration_mode`) is set; there is deliberately no open registration endpoint. New accounts arise only via `POST /api/invitations/:token/accept` (see below).
- **Rate limit:** `@nestjs/throttler` with the default in-memory store. The counter is per process and is lost on restart; with multiple replicas it would not be shared and would have to move to the database (FR-SRV-04b). Behind a reverse proxy in a private network, `X-Forwarded-For` is evaluated (`trust proxy`).

## Team templates, project teams, and permissions (FR-TEAM-01..03, step 7a)

- **Endpoints:** `.../team-templates` (workspace templates; read for members, create, change, and delete for owners and admins) and `.../projects/:projectId/teams` (project teams: instantiate a template via `templateId`, change, remove; for all members).
- **Agents:** Every agent has `capability` (freely definable, e.g. `claude`, `codex`) and `permissions`: `mode` (`read_only`, `edit`, `edit_and_run`, `full`; default `edit`) and `allowedCommands` (up to 50 prefixes, each at most 200 characters, no line breaks or shell operators; only for `edit_and_run`). The migration `0007_agent_permissions` sets existing agents to `edit`.
- **`full` only for owners and admins (403):** A member may not newly set `full`, neither in a template (only owners and admins may there anyway), nor when instantiating a template, nor in the project team. An existing `full` agent may still be saved unchanged (`assertMayGrantFull` in `src/teams/permission-rules.ts`).
- **Codex and `edit_and_run`:** For agents with capability `codex`, `edit_and_run` is rejected (400); Codex has no per-run command prefixes.
- **Snapshot on the job:** Mode and commands are copied into `jobs.permission_mode` and `jobs.allowed_commands` when the job is created (like prompt and capability) and sent to the host with `assignJob`. A later change to the agent affects only new jobs; a retry takes over the state of the original job.

## Workspaces, invitations, projects, audit

All endpoints require sign-in, except the two public invitation endpoints. Body schemas are in `@orca/protocol` (`workspaces.ts`).

| Endpoint | Role | Description |
|---|---|---|
| `POST /api/workspaces` | signed in | creates a workspace; the creator becomes Owner (FR-WS-01) |
| `GET /api/workspaces/:id` | member | workspace with own role and all members |
| `PATCH /api/workspaces/:id/members/:userId` | Owner, Admin | change role, body `{ "role": "owner"\|"admin"\|"member" }` |
| `DELETE /api/workspaces/:id/members/:userId` | Owner, Admin | remove member (also oneself) |
| `POST /api/workspaces/:id/invitations` | Owner, Admin | creates an invite link; body (all fields optional): `role` (`member`\|`admin`, default `member`), `expiresInDays` (default 7), `maxUses` (default 1). The full link `${publicUrl}/invite/<token>` appears **only in this response** |
| `GET /api/workspaces/:id/invitations` | Owner, Admin | invitations with status (`active`, `expired`, `revoked`, `exhausted`), without token |
| `DELETE /api/workspaces/:id/invitations/:invitationId` | Owner, Admin | revokes an invitation |
| `GET /api/invitations/:token` | public | instance name, workspace name, `requiresRegistration` (no valid session) |
| `POST /api/invitations/:token/accept` | public | signed in (body `{}`): joins. Not signed in: body `{ email, displayName, password }` creates the account, joins, and sets the session cookie |
| `POST/GET /api/workspaces/:id/projects` | member | create a project (name, description) or list active projects |
| `GET /api/workspaces/:id/projects/:projectId` | member | project with repositories |
| `POST/GET /api/workspaces/:id/projects/:projectId/repositories` | member | add (`url`, `alias`, `defaultBranch`, default `main`) or list repositories |
| `DELETE /api/workspaces/:id/projects/:projectId/repositories/:repositoryId` | member | remove repository |
| `GET /api/workspaces/:id/audit` | Owner, Admin | the latest 200 audit entries |

- **404 instead of 403:** The `WorkspaceAccessGuard` (`@UseGuards`, optional `@RequireRole("owner", "admin")`) answers non-members and invalid IDs with `404`, so that other people's workspaces cannot be discovered. Members with too low a role get `403`. `@Membership()` provides the checked membership, typed.
- **Role rules:** Only owners may appoint, change, or remove owners. The last owner can neither be demoted nor removed (`409`); the check runs under a row lock on the workspace, so parallel changes cannot bypass it.
- **Invitations:** The token (32 random bytes, base64url) is never stored, only its SHA-256 (`invitations.token_hash`). On accepting, the invitation row is locked with `SELECT ... FOR UPDATE`; usage counter and `CHECK use_count <= max_uses` prevent overbooking. Unknown token: `404`. Expired, revoked, or used up: `410`. Already a member or email address already taken: `409` (the invitation is then not consumed).
- **Repositories:** `url` must be `https://host/path`, `ssh://[user@]host[:port]/path`, or `git@host:path`; credentials in the URL are rejected (no secrets are stored). `alias` must match `^[a-z0-9][a-z0-9-]{0,62}$` (used as the folder name in the runner; additionally a `CHECK` in the database) and is unique per project (`409`).
- **Audit log:** `invitation.created`, `invitation.revoked`, `invitation.accepted`, `member.role_changed`, `member.removed`, `host.enrolled`, `host.revoked`, `runner.policy_changed`, each in the same transaction as the change.

## Hosts and runners

A *host* is a user's machine with `orca-host` (see [apps/host](../host/README.md)), a *runner* is a Docker container per project on a host. All schemas are in `@orca/protocol` (`host-api.ts` for REST, `host.ts` for the wire protocol).

| Endpoint | Access | Description |
|---|---|---|
| `POST /api/workspaces/:id/hosts/registration-tokens` | member | creates a single-use token (valid for 1 hour) and returns `{ join, expiresAt }`; `join` is the command `orca-host join <publicUrl>/hosts/join/<token>` and appears **only in this response**. Only the SHA-256 is in the database |
| `POST /api/hosts/enroll` | public (token) | body `{ registrationToken, name }`; exchanges the token once for `{ hostId, hostToken, workspaceId }` (host token long-lived, only the hash is stored). Unknown `404`, used or expired `410`. Audit `host.enrolled` |
| `GET /api/workspaces/:id/hosts` | member | hosts with status (`online`, `offline`, `paused`), owner, capabilities, resources, limit, and active runners |
| `PATCH /api/workspaces/:id/hosts/:hostId` | host owner | `{ paused?, maxRunners? }` (1 to 32); the connected host gets the new settings immediately. Other members: `403` |
| `DELETE /api/workspaces/:id/hosts/:hostId` | host owner | revokes the token, stops the runners, closes the connection (close code 4403). Audit `host.revoked` |
| `POST /api/workspaces/:id/projects/:projectId/runners` | member, only on own host | body `{ hostId }`; creates the runner (`starting`, policy `own_only`) and sends `startRunner`. `409` if the host is offline, paused, not connected, or at capacity, or a runner for the project already runs there; `403` for someone else's host |
| `GET /api/workspaces/:id/projects/:projectId/runners` | member | all runners of the project including host, owner, state, and policy (active first) |
| `PATCH .../runners/:runnerId` | runner owner | `{ policy: "own_only" \| "approval" \| "everyone" }`; audit `runner.policy_changed` |
| `POST .../runners/:runnerId/stop` | runner owner | sets the runner to `stopped` and sends `stopRunner` |

The policy is stored and displayed; it is enforced only once there are jobs. When a member is removed, their hosts and runners are **not** yet stopped automatically (FR-WS-04, open).

### Hosts' WebSocket protocol (`/api/hosts/connect`)

The host connects **outbound** over WebSocket (FR-SRV-08). The endpoint hangs as a `ws` server (`noServer`) on the `upgrade` event of the Nest HTTP server, so it runs on the same port as the API; Caddy passes WebSockets through with `reverse_proxy` without further configuration. Deliberately no `@nestjs/platform-ws`/gateway: its message format (`{ event, data }`) and handler decorators could not be bound to the Zod unions without type assertions; this way every message is parsed directly with `HostToServerMessage` or `ServerToHostMessage`. All messages are JSON text with the discriminator `type`; invalid messages close the connection (4400).

| Direction | `type` | Content |
|---|---|---|
| Host → Server | `hello` | `protocolVersion`, `hostId`, `token`, `version`, `capabilities[{name, version?}]`, `resources{cpus, memoryMb}`, `runners[]` (state of the containers on the host); must be the first message (timeout 10 s) |
| Host → Server | `heartbeat` | `runners[]`; every 15 s |
| Host → Server | `runnerStatus` | `runnerId`, `state` (`starting`, `running`, `stopped`, `failed`), `error?` |
| Server → Host | `welcome` | `protocolVersion`, `heartbeatIntervalMs`, `settings{maxRunners, paused}` |
| Server → Host | `reject` | `code` (`unauthorized`, `revoked`, `incompatible_version`, `protocol_violation`), `reason` (human-readable), after which the server closes (codes 4401, 4403, 4426, 4400) |
| Server → Host | `heartbeatAck`, `settings` | acknowledgement or changed settings |
| Server → Host | `startRunner` | `runnerId`, `projectId`, `repositories[{alias, url, defaultBranch}]` |
| Server → Host | `stopRunner` | `runnerId` |
| Server → Host | `assignJob` | `jobId`, `jobNumber`, `projectId`, `runnerId`, `branch` (`orca/job-<number>`), `repositories[]`, `prompt{team, agent, instruction}`, `limits{timeoutMs, maxTurns}`, `capability` (`claude` or `codex`: which CLI the host starts), `permissions{mode, allowedCommands[]}` (the agent's permission mode, step 7a), `commitTrailer` (`Orca-Job: #<number>`) |
| Server → Host | `cancelJob` | `jobId`, `runnerId` |
| Host → Server | `jobStatus` | `jobId`, `status` (`running`, `waiting_for_input`, ...), `error?` |
| Host → Server | `jobOutput` | `jobId`, `seq` (per job from 1, without gaps), `chunks[{kind: text, tool, status, error; text}]` (at most 16 KB) |
| Host → Server | `agentRequest` | `jobId`, `requestId` (UUID, generated by the MCP server), `call{tool, input}`; `tool` is `post_message`, `ask_human`, or `read_messages`, `input` is validated per tool |
| Server → Host | `agentResponse` | `jobId`, `requestId`, `outcome`: `{ok: true, result}` or `{ok: false, error}` (message for Claude) |
| Host → Server | `jobResult` | `jobId`, `status` (`succeeded`, `failed`, `cancelled`), `error?`, `summary?`, `repositories[{alias, branch, pushed, commitCount, pullRequestUrl?, compareUrl?, error?}]` |

- **Version (FR-SRV-13):** Before anything else, `protocolVersion` is checked (`HOST_PROTOCOL_VERSION`, currently 5; version 4 brought `agentRequest`/`agentResponse`, version 5 brings `capability` and `permissions` in `assignJob`). A host below version 5 is rejected with `incompatible_version` and a request to update, before the remaining fields are parsed.
- **Authentication:** `hostId` plus token in `hello`; the token's SHA-256 is compared in constant time with `hosts.token_hash`. Unknown or wrong `unauthorized`, revoked `revoked`. A new connection of the same host replaces the old one (4409).
- **Heartbeat and offline (FR-RUN-06):** The host sends `heartbeat` every 15 s, the server updates `hosts.last_seen_at` and answers with `heartbeatAck`. A periodic check sets hosts without a heartbeat for 45 s to `offline` and their active runners to `stopped`; a later heartbeat makes the host `online` again. All values are configurable via the `ORCA_HOST_*` variables. Running jobs of these runners go back into the queue (FR-RUN-06).
- **Reconciliation after `hello`:** Runners the server knows as `starting` but the host does not get `startRunner` again; those known as `running` but missing count as `stopped`; containers that the server no longer knows as active get `stopRunner`.
- **Retries:** An `agentRequest` with a known `requestId` of the job produces no second effect; the server answers with the stored result (table `agent_requests`, primary key `(job_id, request_id)`). A request that is still running is not executed twice when retried; the answer comes as soon as it is available.
- **HA note (FR-SRV-04b):** The database is the source of truth for status, heartbeats, and runners. The open sockets exist only as a transport handle in `HostConnections` in memory. With multiple replicas, `HostConnections.send` would have to forward via Postgres LISTEN/NOTIFY to the replica holding the socket (not implemented at present); the offline check is purely database-based and idempotent.

## Jobs, output, and change set

- **Output (FR-JOB-06, FR-SRV-09):** Every `jobOutput` is stored as a row in `job_output` (primary key `(job_id, seq)`). An already known `seq` (a retry after a host reconnect) is discarded and not reported again. New blocks go to the replicas as the pub/sub event `jobOutput {projectId, jobId, seq}`; browsers reload the blocks from their last `seq` via `GET .../jobs/:jobId/output?afterSeq=&limit=`. The response names `nextAfterSeq` (`null` at the end). Individual blocks do **not** land in the chat.
- **Capability and queue (FR-JOB-03/04):** The scheduler assigns a job only to runners whose host reports the agent's capability (`claude` or `codex`). If it is missing, the chat and the queue show "No runner with capability codex available."; if a matching runner is at capacity, "All runners with capability ... are at capacity."
- **Result (FR-JOB-07, FR-MERGE-01/02):** The `jobResult` sets status, `finished_at`, `error`, and the summary (`jobs.summary`) and creates a row in `job_repositories` per repository (change set). The thread contains an agent message (summary, or else the last text block of the output) and a `job_status` message with, per repository, "PR: ...", "Compare: ...", "no changes", or the error. Results for cancelled or already completed jobs remain without effect. Afterwards, scheduling runs again because the runner is free.
- **Usage limit (FR-RUN-09):** If a failed job reports a "usage limit", a system message appears in the main chat: the capability is temporarily unavailable. The capability is not blocked automatically in the process; an intervention in scheduling is still missing.
- **Time limit (FR-JOB-09):** Every job takes over the time and turn limits at creation (snapshot in `jobs.timeout_ms`, `jobs.max_turns`) and sends them in `assignJob`. The watchdog (`JobWatchdog`) periodically checks jobs in `assigned`, `running`, or `waiting_for_input` (so the wait for an answer counts too): if more than the time limit plus grace period has passed since `assigned_at` and there is no result, the job becomes `failed` and the host gets `cancelJob`.
- **Retry (FR-JOB-10):** `POST .../jobs/:jobId/retry` is allowed for `failed` and `cancelled` and returns `201` with the new job. The new job takes over agent, task, repositories, and limits, gets a new number and the branch `orca/job-<number>`, points to the original via `retry_of_job_id`, and gets its own thread. The thread root is unique per job: the old thread says "New attempt: #<number>", the new root is a system message in the main chat. As with cancelling, the creator, the runner's owner, and admins are authorized; otherwise `403`, running jobs `409`.
- **Agent tools (FR-MCP-02, 03, 05):** `AgentToolsService` (`src/agent-tools`) answers the host's `agentRequest`. `post_message` creates an agent message in the job's thread (`announce` via pub/sub). `read_messages` reads the project's history: `scope` `thread` or `main`, `limit` (default 20, at most 100), cursor `before` for older messages, and `mentionsMe`, which returns only messages that mention this job's agent. `ask_human` creates a question (`agent_questions`, status `pending`) and sets the job to `waiting_for_input`; there is at most one open question per job. A human's next reply in the thread answers it: it is stored in the same transaction, the question becomes `answered`, the job runs again, and the waiting request gets the answer as `agentResponse` (`messageUpdated` updates the view). If the job ends (cancellation, result, time limit, or lost runner), the open question becomes `closed` and the agent gets an error message. Jobs that are not running answer tools with a message about the status; a tool call from a host other than the job's is rejected.
- **Detail:** `GET .../jobs/:jobId` returns `repositories` (per repository with `prNumber`, `prState`, `mergeable`, `mergeCommitSha`, `mergeError`, `mergeOrder`), `summaryLength`, and `changeSet` (or `null`). The rights `canApprove` and `canResolveConflicts` apply to the requesting user; the server checks again on execution.

### Change sets and merge (FR-MERGE-01..05, FR-CHAT-06, FR-NOTI-01, step 7b)

- **Creation:** A `jobResult` with at least one pushed repository that has a PR creates exactly one change set per job (`change_sets`, `job_id` unique, status `open`). Afterwards, the server queries the PR state once (`refreshChangeSet`). The PR's number is in `job_repositories.pr_number`.
- **States** (`change_set_status`): `open`, `approved`, `merging`, `merged`, `partially_merged`, `conflict`, `failed`, `closed`. The state per PR (`pr_state`): `open`, `merged`, `closed`, `conflict`, `unknown`; `null` means: no PR.
- **Approval:** `POST .../jobs/:jobId/change-set/approve-and-merge`. Owners and admins are allowed; the job's creator only if `projects.members_may_merge` is set. Agents have no access. For `open` changes that are not mergeable, it is forbidden: a repository without a PR makes the change set unmergeable for hello-orca ("merge manually"); a conflict or a PR without state ("please refresh status") returns `409` with a reason. If the job's runner is not on a connected host (`hosts.status = offline` or runner not `running`), the approval returns `409` with "Runner of <name> is offline." On success, the server sets `approved`, writes `job_repositories.merge_order` (order from `projects.merge_order`, repositories not named alphabetically after the named ones), sets `merging`, and sends `mergeChangeSet` to the runner's host (`runnerId`, `repositories[{alias, prNumber, url, mergeOrder}]`, `method` from `projects.merge_method`).
- **Merge settings:** `GET|PUT .../projects/:projectId/merge-settings` with `mergeOrder` (aliases, must be repositories of the project, each once), `mergeMethod` (`merge`, `squash`, default, `rebase`), and `membersMayMerge` (default `false`). Any member may read; only owners and admins may write (`403` otherwise).
- **PR state:** `POST .../change-set/refresh` sends `refreshChangeSet`; the host answers with `prStatus`, the server updates the rows, recomputes the state (`statusAfterRefresh`), and publishes `jobUpdated`. During `approved` and `merging`, the state stays unchanged.
- **Ready for approval (FR-NOTI-01):** When a change set becomes ready on query (all PRs open and mergeable), the server writes a one-time system message in the main chat: `@<creator's handle> Change set #<n> is ready for approval`, with a mention. In-app only.
- **Result of the merge:** `mergeResult` (status `merged`, `partially_merged`, `conflict`, `failed`) updates the rows (`pr_state`, `merge_commit_sha`, `merge_error`) and the state. The thread gets a `job_status` message per repository and finally the overall state. The host merges only if all PRs are mergeable beforehand; GitHub cannot perform merges across several repositories atomically, so an error after the first merge reports `partially_merged` with the state per repository.
- **Audit (FR-AUD-01/03):** `change_set.approved` (approval), `change_set.merged` (merged), `change_set.merge_failed` (conflict, partial, or failed). The actor is the approver; without one (deleted user), the entry is omitted.
- **Conflict job (FR-MERGE-05):** `POST .../jobs/:jobId/change-set/conflict-job`, only in state `conflict` and for the same roles as for a retry. The new job has the same agent assignment, the original job's branch, and the flag `existing_branch`. `assignJob` then carries `existingBranch: true`, the host checks out the remote branch (`origin/<branch>`) and reads the existing PR instead of creating a new one. The task asks to merge the base branches and resolve the conflicts.
- **Limits:** Delivery goes over the socket of the replica that holds the host. If no replica holds the socket, a change set stays in state `merging` after approval; the approval therefore checks beforehand whether the runner is running. A conflict job requires that all pushed repositories of the original job are still on the runner. A conflict job cannot start automatically after the merge run.

### Coordinator, plans, and dependencies (FR-KOOR-01..05, FR-JOB-12, FR-MCP-04, step 7c)

- **Coordinator per project (FR-KOOR-01):** Every project gets a team with the agent `@koordinator` (capability `claude`). On a handle collision, `koordinator-<6 hex>` is used. The team is protected: changing or deleting returns `409`. `GET|PUT .../projects/:projectId/coordinator` reads and sets `planApprovalRequired` (default `true`) and the prompt (at most 30000 characters); owners and admins may write. An `@koordinator` message in the project creates a Coordinator job (`jobs.coordinator = true`) that runs in the thread.
- **Coordinator tools (FR-MCP-04):** `request_job` issues a task to another agent (`requested_by_job_id`, `request_depth`); at most 10 tasks per job, depth at most 3 (beyond that "too deep"). With `dependsOnCurrent`, the new task waits for the requester to finish. `propose_plan` stores a plan (`plans`, `plan_tasks`, at most `PLAN_MAX_TASKS` = 20 subtasks). The dependencies between the subtasks must form an acyclic graph; targets and repositories are checked against the project. Both tools run via `CoordinatorToolsService` (`src/plans`), which the `HostGateway` calls; agents without the Coordinator role get an error message (`AgentToolsService`).
- **Plan states (FR-KOOR-03):** `proposed` → `approved` or `rejected`; then `executing` → `done` or `failed`. Without an approval requirement, the plan starts immediately (`approved`). `GET .../plans/:planId` returns the plan with `canEdit` and `canApprove` for the requester. `POST .../plans/:planId/approve` and `.../reject` are reserved for owners and admins, otherwise `403`; `PUT .../plans/:planId/tasks` changes the plan only before approval (owners, admins, or the plan's requester, `mayChangePlan`). Approval, rejection, and change write audit entries (`plan.approved`, `plan.rejected`, `plan.edited`); the settings write `coordinator.settings_changed`.
- **Execution (FR-KOOR-02):** `PlanProgressService` (in `JobsModule`) creates the jobs per subtask only once it is startable and evaluates the plan after each completed job (`jobFinished`, `evaluate`). A subtask behind a failed or cancelled predecessor counts as blocked; if all remaining subtasks are final, the plan is `failed`, otherwise `done`.
- **Dependencies (FR-JOB-12):** Table `job_dependencies` (job waits for job). The scheduler skips jobs with open predecessors and shows "Waiting on #n" as the queue reason; if a predecessor has failed, "(failed)" is added. Only after all predecessors have ended is the job scheduled.
- **Redistribution (FR-KOOR-04):** `POST .../jobs/:jobId/retarget` reassigns the agent of a waiting job (body `RetargetJobRequest`). Only `queued` and no Coordinator runs; owners, admins, and the job's creator are authorized, otherwise `403`. Audit: `job.retargeted`.
- **Migration:** `0009_coordinator_plans.sql` creates the enum values, the tables `job_dependencies`, `plans`, `plan_tasks`, and the columns `projects.plan_approval_required`, `project_agents.coordinator` (partial unique index per project), `jobs.coordinator`, `jobs.requested_by_job_id`, and `jobs.request_depth`. The data step creates the Coordinator team and agent for existing projects. The wire protocol is at version 7 (`HOST_PROTOCOL_VERSION`); the tools `request_job` and `propose_plan` belong to the agent tool enum.

### Schema changes (step 7b)

The migration `0008_change_sets.sql` creates `change_sets`, extends `job_repositories` (PR and merge fields), `jobs.existing_branch`, `projects` (`merge_order`, `merge_method`, `members_may_merge`), and the audit actions. The wire protocol was at version 6 back then (now 7, see step 7c).

### CSRF protection

The session cookie has `SameSite=Lax`: browsers do not send it on cross-site `POST`/`PUT`/`PATCH`/`DELETE`. In addition, the global `JsonOnlyGuard` requires `Content-Type: application/json` for all modifying methods (otherwise `415`). Cross-site forms cannot send this type, and a cross-origin `fetch` with this type triggers a CORS preflight that the server never approves. `GET` never changes data. Prerequisite: do not enable CORS and do not add endpoints that accept other body formats (e.g. forms or file uploads without their own protection).

## Files (shared files of a project)

Every project has a Files area: a file store into which all of the project's runners put files and from which they read other agents' files (tools `list_files`, `read_file`, `write_file`, see `apps/runner-mcp`). Humans see it in the "Files" tab of the project page. Metadata is in `project_files` (one path per project is unique, writing replaces), the bytes under `<ORCA_DATA_DIR>/files/<projectId>/<storageKey>`.

| Endpoint | Who | Purpose |
|---|---|---|
| `GET /api/workspaces/:ws/projects/:p/files?prefix=` | members | List, used space, limits |
| `PUT /api/workspaces/:ws/projects/:p/files/content?path=` | members | Upload; body = bytes, `Content-Type: application/octet-stream` and header `x-orca-upload` (CSRF protection instead of "JSON only") |
| `GET /api/workspaces/:ws/projects/:p/files/:id/content` | members | Download; only images and PDF inline, everything else as an attachment, always `nosniff` and sandbox CSP |
| `DELETE /api/workspaces/:ws/projects/:p/files/:id` | members | Delete |
| `GET/PUT /api/host/jobs/:jobId/files[/content]` | host (`x-orca-host-id` + `Authorization: Bearer <host token>`) | The agents' tools; only for running jobs on a runner of this host |

`FilesService` is exported so that other modules (e.g. attachments in chat) can use files from Files.
