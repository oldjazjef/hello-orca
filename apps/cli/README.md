# hello-orca command line

`hello-orca` puts together a team of models and delegates work to it. A person can use it, and so can an agent such as
Claude Code that coordinates the others. It works in two ways:

- **On this machine**, without a server: it starts Claude Code (`claude`) and Codex (`codex`) with your own sign-ins.
- **Against a hello-orca server**: it drives the teams, jobs, plans and change sets of a running instance.

## Install

Needs Node 22, pnpm, git and at least one of the two CLIs, signed in.

```sh
pnpm install
pnpm --filter @orca/cli build
npm install -g ./apps/cli      # links the `hello-orca` command to this checkout
```

## On this machine

In a git repository with at least one commit:

```sh
hello-orca init                                   # assembles the team, writes hello-orca.team.json
hello-orca delegate coder "Add a health endpoint with a test"
hello-orca delegate reviewer "Review it" --after 1
hello-orca reply 1 "Also cover the error case"
hello-orca diff 1 && hello-orca merge 1
```

Or let the planner split a goal, adding specialists where the team lacks one:

```sh
hello-orca plan "Add dark mode" --out plan.json   # read it, edit it
hello-orca run plan.json --background
hello-orca wait                                   # until everything has finished
```

### The team

`init` creates `architect` (also the planner), `coder`, `reviewer` and `scout`, using both CLIs if both are installed.
Change `hello-orca.team.json` as you like: per member the CLI (`claude` or `codex`), `model`, `effort`, `role`,
`access` and, for Claude, `commands` (shell command prefixes it may run, e.g. `["pnpm test"]`).

### What an agent may do

There is no container around the agents here, unlike in a server's runner:

| `access` | Claude Code | Codex |
| --- | --- | --- |
| `read` | reads files and searches the web | read-only sandbox |
| `edit` | changes files; shell only for `commands` | workspace sandbox |
| `full` | no permission checks | no sandbox, no approvals |

Your own CLI settings (for example permissions you allowed for Claude Code) still apply. Specialists added by a plan
get `read` or `edit`, never `full` or shell commands. A delegated agent cannot delegate again.

A task that may change files works in its own git worktree on `hello-orca/task-<n>`, which hello-orca commits. Nothing
reaches your branch before `hello-orca merge <n>`. A task started with `--after` builds on its predecessors' commits
and gets their results. Tasks, logs and worktrees are in `.hello-orca/`, which git ignores.

## With Claude Code as the coordinator

```sh
hello-orca skill     # writes .claude/skills/hello-orca/SKILL.md into the repository
hello-orca guide     # the same instructions, for any other agent
```

On Windows, pass anything longer than one plain line with `--file task.md`: the `.cmd` shims in between cut arguments
at the first line break. Node managed by Volta also turns every error code into 126, so scripts should read the status
from `--json`.

Then ask Claude Code, for example: "Use the hello-orca team to add the export feature." Every command takes `--json`.
Exit codes: `0` ok, `1` failed, `2` usage, `3` still running, `4` waiting for a decision or an answer (server).

## Against a server

```sh
hello-orca server login https://orca.example.com --email you@example.com
hello-orca server use "My project"
hello-orca server team-add "Development"          # a team template of the workspace
hello-orca server delegate @dev "Fix the login bug"
hello-orca server ask "Add an export to CSV"      # the coordinator plans
hello-orca server wait 12                         # exit 4: a plan or question waits
hello-orca server approve 12
hello-orca server merge 13
hello-orca server help
```

Only the session token is stored (`session.json` in your config folder), never the password. The server applies the
same roles and permissions as in the web app.
