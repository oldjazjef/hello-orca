# End-to-end tests

These tests run hello-orca's flows for real instead of against scripted fakes:

- **Real git**: worktrees, merges of predecessor branches, conflicts, pushes with retry, through the real sidecar script
  (`images/runner/orca-git.sh`) to a local git server (`git http-backend` over HTTPS with a self-signed certificate).
- **Real CLIs**: Claude Code and Codex in the versions of the runner image, against a mock model
  (`src/mock-llm.ts`: Anthropic Messages API and OpenAI Responses API). Only the model's answers are scripted; tool calls,
  hello-orca's MCP tools, sessions and repair rounds run in the real CLI.
- **Real server**: the built server as its own process on a fresh database `orca_e2e`, driven through its HTTP API.
- **Real host code**: client, runner manager, job and change set executors, tool relay and file bridge.

What is replaced (see `src/local-runtime.ts`): Docker. A runner is a set of folders; the commands the host would
`docker exec` run as local processes with the container paths mapped to those folders. GitHub's pull request side is
`src/fake-github.ts` (`gh pr list/create/view/merge/close`, checks set by the test).

| File | What it covers |
| --- | --- |
| `test/host-git.e2e.test.ts` | Job → commit → push → PR; predecessor branches; conflict; follow-up on an existing branch; parallel plan jobs on one branch; verify command with a repair round; Codex on an OpenAI-compatible endpoint (the Ollama path) |
| `test/stack-merge.e2e.test.ts` | Chat → job → PR; auto-merge waits for pending checks, merges when green, does not merge red checks |
| `test/cli.e2e.test.ts` | The `hello-orca` CLI: local Claude and Codex (worktree, review, reply, merge); against the server (delegate, wait, result, merge) |
| `test/stack-board.e2e.test.ts` | An agent reads, renders and edits the project board through the runner MCP server |
| `test/stack-continue.e2e.test.ts` | A reply in a finished job's thread resumes the Claude session on the same branch and PR |
| `test/stack-plan.e2e.test.ts` | The coordinator proposes a plan; dependent plan jobs on one branch; one PR merged when the plan is done |

## Running

```sh
pnpm install
pnpm --filter @orca/server --filter @orca/runner-mcp --filter @orca/cli build
apps/e2e/scripts/install-clis.sh          # Claude Code + Codex in the runner image versions, into apps/e2e/.clis
DATABASE_URL=postgres://orca:orca@localhost:5432/orca pnpm --filter @orca/e2e test:e2e
```

The role in `DATABASE_URL` needs the right to create databases. `ORCA_E2E_VERBOSE=1` prints the host's and the server's
log. Requires git, openssl and Linux (`setsid`).

In CI the workflow `PR checks` runs them on every pull request; the repository variable `ORCA_PR_CHECKS` (`off`,
`light`, `full`) sets how much runs.
