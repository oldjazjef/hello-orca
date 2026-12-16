# @orca/web

hello-orca's Angular frontend (Angular 22, standalone components, zoneless with signals, builder `@angular/build:application`). The build is served by the server (`apps/server`).

## Status

Setup wizard, sign-in, workspaces, projects, and invitations:

- **Routes:** `/setup` (setup, only while open), `/login`, `/` (home page with the user's name, workspaces, Sign out and "Sign out everywhere", system status). Functional guards in `src/app/auth/guards.ts`: setup open -> `/setup`, not signed in -> `/login`, otherwise home page. For this, `AuthState` queries `GET /api/setup/status` and `GET /api/auth/me`.
- **Workspaces:** The workspace switcher in the header (`WorkspaceState`) lists all of the user's workspaces (FR-WS-05). The home page links to them and creates new ones. `/w/:workspaceId` shows projects and the form for new projects, `/w/:workspaceId/members` shows members (change role, remove) and invitations (create link, show once and copy, list, revoke); only owners and admins see the administration. `/w/:workspaceId/p/:projectId` shows a project with its repositories (add with alias, URL, and default branch; remove). The forms validate with the same Zod schemas as the server.
- **Invitation page:** `/invite/:token` is deliberately reachable without a guard. It shows the instance and workspace and, depending on the session, "Join" or a registration form (name, email, password). Invalid links (`404`) and no-longer-valid ones (`410`) get their own message. "Sign in" leads with `?returnUrl=/invite/<token>` to sign-in and back afterwards (only invitation addresses are allowed as a target).
- **401 everywhere:** `unauthorizedInterceptor` redirects to `/login` when the session has expired or ended (except for login, `/api/auth/me`, and setup, which react themselves).
- **Setup wizard:** four steps (instance, admin account, confirm address with the current origin as default, first workspace) as typed reactive forms. Via `zodValidator`, the validation uses the schemas from `@orca/protocol` directly and is thus identical to the server.
- **ApiClient:** parses every response with the Zod schema from `@orca/protocol`. Modifying requests always send a JSON body. Cookies are sent automatically same-origin.
- **Tests (selection):** mention autocomplete and parsing (`mention-autocomplete.spec.ts`), composer keyboard (`chat-composer.spec.ts`), `ProjectStream` with a fake WebSocket (parsing, reconnect with resubscribe, backoff, release) (`project-stream.spec.ts`), states of the thread panel: waiting with reason, running, cancelled, 403 message, "Retry" only for failed and cancelled jobs, change set with links (`thread-panel.spec.ts`), output store with dedupe by `seq` and reloading (`job-output.spec.ts`), change set (`change-set.spec.ts`), validation of team and agents including permissions and command field (`team-form.spec.ts`). Fake sockets are provided by `realtime/stream-test-helpers.ts`.

- **Project chat (FR-CHAT-01..04):** `/w/:workspaceId/p/:projectId` shows the main chat (`src/app/chat/project-chat.ts`). Messages are styled by type: humans, agents (with a badge), task status, and system notices. "Load older" fetches more messages by cursor. The composer sends with Enter, Shift+Enter makes a new line, and `@` suggests members, teams, and agents (`mention-autocomplete.ts`, suggestions from `mention-candidates`). Messages that started a task show a chip `#number · status`; it opens the thread panel (`thread-panel.ts`) with status, queue reason (FR-JOB-04), branch, agent, host, and runner owner (FR-JOB-11), the thread's messages, and "Cancel" (FR-JOB-08). The server checks permission; a rejection shows its message. The state is in `ChatStore`, which is provided per view.
- **Teams (FR-TEAM-01..03):** On the project page, "Teams" lists the teams with their agents, instantiates a template, and adjusts team and agents. Under "Workspace", owners and admins manage the templates. Both use the same components: `TeamEditor` (team fields) and `AgentsEditor` (handle, role, capability, allowed repositories, permission). Validation runs via `buildTeamInput` with the `TeamInput` schema from `@orca/protocol`.
- **Permission per agent (step 7a):** The "Permission" selector offers the four modes labeled "Read only", "Edit files", "Edit files and run approved commands", and "Allow everything (recommended only in isolated runners)", each with a short explanation below (`PERMISSION_MODE_OPTIONS` in `team-form.ts`). In the "Edit files and run approved commands" mode, a text field for the commands appears, one line per command; invalid lines are reported on the field. The UI does not know the user's role in this form: "Allow everything" is always selectable, and the server rejects it for members with 403. For Codex agents, "Edit files and run approved commands" is not available (checked by `TeamInput`).
- **Job thread (FR-JOB-06/07/10, FR-MERGE-02):** The thread shows status, reason, branch, host, and owner as before, plus the live output (`src/app/chat/job-output-view.ts`, monospace, text normal, tool calls muted with name, status small, errors red). `JobOutputStore` loads the blocks page by page via `GET .../jobs/:jobId/output` and, on every `jobOutput` event with a higher `seq`, appends the missing blocks; known `seq` values are discarded. The view follows along as long as the user is at the bottom. The change set (`src/app/chat/change-set.ts`) shows per repository branch, commits, link to the PR or comparison, "no changes", or the error. "Retry" appears for failed and cancelled jobs and opens the new job. The job chips in the main chat update via `jobUpdated`.
- **Change set and merge (step 7b):** The change set in the thread (`src/app/chat/change-set.ts`) shows per repository branch, merge order, the PR's state as a badge (open, merged, closed, conflict, unknown), the link to the PR or comparison, and "merge manually" if there is no PR. Below are status, merge method, and approver, the actions "Approve and merge" (only if the server permits approval and the change set is open and mergeable), "Refresh status" (except during a merge), and "Let the agent resolve the conflict" (only on conflict). `ChatStore` executes the actions and disables the buttons during the call. The merge settings (`src/app/project/merge-settings-section.ts`) are shown on the project page: owners and admins edit order (aliases, comma-separated), merge method, and "Members may merge"; for everyone else it is read-only. The section gets the role via `GET /api/workspaces/:id`.
- **Coordinator (step 7c):** In the thread of a Coordinator job and in the chat, `PlanCard` (`src/app/chat/plan-card.ts`) shows the plan with state (waiting for approval, approved, rejected, running, completed, failed), subtasks with target, dependencies, repositories, and the state of each job including queue reason. "Approve plan" and "Reject" appear only if the server permits them (`canApprove`); "Edit" (`canEdit`) opens the draft with removing subtasks and changing target and task. The draft is checked before sending with `EditPlanRequest` from `@orca/protocol` (cycles and empty plans are reported). The card reloads when the chat reports an event (`planRefresh`).
- **Redistribution (FR-KOOR-04):** In the thread panel, for waiting jobs without a Coordinator run, a form with a target handle appears; `canRetargetJob` (`job-labels.ts`) decides visibility, `ChatStore.retargetJob` calls `POST .../jobs/:jobId/retarget`.
- **Coordinator settings (FR-KOOR-01/03):** `CoordinatorSettingsSection` (`src/app/project/coordinator-settings-section.ts`) on the project page shows handle and approval requirement; owners and admins edit approval requirement and prompt (at most 30000 characters), members see the state. The role comes from `GET /api/workspaces/:id`.
- **Live updates:** `ProjectStream` (`src/app/realtime/project-stream.ts`) holds a WebSocket connection to `/api/projects/stream` (same origin, `ws` or `wss` depending on the page). Projects are subscribed and released per view. On a drop, it reconnects with exponential backoff (0.5 s to 30 s) and resubscribes all projects. Incoming messages are validated with the `ProjectServerMessage` schema; invalid ones are discarded. The runner section takes `runnerUpdated` immediately; the host list is still polled every 5 s because host status is not streamed.
- **Bundle:** The project page is loaded lazily (own chunk) so that the initial bundle stays under the budget (`angular.json`). State after step 7c: about 873 kB initial (warning from 900 kB).

## Commands

```bash
pnpm --filter @orca/web dev        # ng serve on http://localhost:4200, /api is forwarded to http://localhost:3000
pnpm --filter @orca/web build      # output: apps/web/dist/web/browser
pnpm --filter @orca/web typecheck
pnpm --filter @orca/web lint
pnpm --filter @orca/web test       # Vitest via @angular/build:unit-test (jsdom)
```

For `dev`, the server (`pnpm --filter @orca/server dev`) must be running with a reachable database.

## Serving by the server

The server serves the folder from `WEB_DIST_DIR` (everything except `/api/*`, with SPA fallback to `index.html`). The local default is `apps/web/dist/web/browser`, in the Docker image `/app/web`. If the folder is missing, the server starts anyway and only warns.

## Strict typing

- `tsconfig.base.json` with all strict flags, plus Angular `strictTemplates`, `strictInjectionParameters`, and `strictInputAccessModifiers`.
- No `any`, no type assertions, no `@ts-ignore` (ESLint `strictTypeChecked`, checked with `pnpm lint`).
- HTTP responses are parsed with the schemas from `@orca/protocol`, not just typed.

## TypeScript version

Angular 22 requires TypeScript `>=6.0 <6.1`. `@orca/web` therefore uses TypeScript `~6.0`; the other packages stay on `~5.9` (typescript-eslint 8.74 supports both).
