import { type AgentSocketOutcome, PullRequestSummary, type PullRequestToolCall } from "@orca/protocol";
import { z } from "zod";
import { errorText } from "./errors.js";
import type { GitSidecar } from "./git-sidecar.js";
import { ghRepoOf } from "./job-plan.js";

// Pull request tools of the agents (`list_pull_requests`, `close_pull_request`): agents have no GitHub login of their
// own, so the host runs `gh` in the git sidecar with the host owner's login, only for the job's repositories.

/** A repository of a job as the host knows it from `assignJob`. */
export interface JobRepository {
  readonly alias: string;
  readonly url: string;
}

const MAX_ERROR = 1500;
const LIST_FIELDS = "number,title,state,headRefName,baseRefName,url,isDraft,updatedAt";

/** `gh pr list` for `repo` (`[HOST/]OWNER/REPO`); arguments without a shell. */
export function listPullRequestsArgv(repo: string, state: string, limit: number): string[] {
  return ["gh", "pr", "list", "--repo", repo, "--state", state, "--limit", String(limit), "--json", LIST_FIELDS];
}

/** `gh pr close` for `repo`; the branch stays (no `--delete-branch`). */
export function closePullRequestArgv(repo: string, number: number, comment: string | undefined): string[] {
  return ["gh", "pr", "close", String(number), "--repo", repo, ...(comment === undefined ? [] : ["--comment", comment])];
}

/** Picks the repository of the call: the named alias, or the only repository of the job. */
export function resolveRepository(repositories: readonly JobRepository[], alias: string | undefined): { repo: string; alias: string } | { error: string } {
  const names = repositories.map((repository) => repository.alias).join(", ");
  let chosen: JobRepository | undefined;
  if (alias === undefined) {
    if (repositories.length !== 1) {
      return { error: repositories.length === 0 ? "This job has no repository." : `Please name the repository (one of: ${names}).` };
    }
    chosen = repositories[0];
  } else {
    chosen = repositories.find((repository) => repository.alias === alias);
    if (chosen === undefined) {
      return { error: `Unknown repository "${alias}". This job has: ${names === "" ? "none" : names}.` };
    }
  }
  if (chosen === undefined) {
    return { error: "This job has no repository." };
  }
  const repo = ghRepoOf(chosen.url);
  if (repo === undefined) {
    return { error: `Repository "${chosen.alias}" is not on GitHub; pull requests are only available there.` };
  }
  return { repo, alias: chosen.alias };
}

export interface PullRequestBridgeOptions {
  /** The git sidecar; a getter because it is created after the relay. */
  readonly git: () => GitSidecar | undefined;
}

/** Runs the pull request tools of a job in the git sidecar. */
export class PullRequestBridge {
  constructor(private readonly options: PullRequestBridgeOptions) {}

  async handle(call: PullRequestToolCall, repositories: readonly JobRepository[]): Promise<AgentSocketOutcome> {
    const git = this.options.git();
    if (git === undefined) {
      return { ok: false, error: "Pull requests are not available on this host." };
    }
    const target = resolveRepository(repositories, call.input.repository);
    if ("error" in target) {
      return { ok: false, error: target.error };
    }
    try {
      switch (call.tool) {
        case "list_pull_requests": {
          const result = await git.start(undefined, listPullRequestsArgv(target.repo, call.input.state, call.input.limit)).finished;
          if (result.exitCode !== 0) {
            return { ok: false, error: failure("gh pr list", result.stderr || result.stdout, result.exitCode) };
          }
          const parsed = z.array(PullRequestSummary).safeParse(JSON.parse(result.stdout.trim() === "" ? "[]" : result.stdout));
          if (!parsed.success) {
            return { ok: false, error: "The answer of gh pr list could not be read." };
          }
          return { ok: true, result: { tool: "list_pull_requests", repository: target.alias, pullRequests: parsed.data } };
        }
        case "close_pull_request": {
          const result = await git.start(undefined, closePullRequestArgv(target.repo, call.input.number, call.input.comment)).finished;
          if (result.exitCode !== 0) {
            return { ok: false, error: failure("gh pr close", result.stderr || result.stdout, result.exitCode) };
          }
          return { ok: true, result: { tool: "close_pull_request", repository: target.alias, number: call.input.number } };
        }
      }
    } catch (error: unknown) {
      return { ok: false, error: clip(`Pull request tool failed: ${errorText(error)}`) };
    }
  }
}

function failure(command: string, output: string, code: number): string {
  const text = output.trim();
  const hint = /auth|login|token/i.test(text) ? " Is GitHub signed in on the host (Hosts › Agent sign-ins)?" : "";
  return clip(`${command} failed${text === "" ? ` (code ${String(code)})` : `: ${text}`}.${hint}`);
}

function clip(text: string): string {
  return text.length > MAX_ERROR ? `${text.slice(0, MAX_ERROR - 1)}…` : text;
}
