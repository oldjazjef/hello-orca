import { z } from "zod";

// Pull request tools for agents in the runner. Agents have no GitHub login of their own (it lives only in the git
// sidecar, see apps/host/README.md); the host runs `gh pr list` / `gh pr close` in the sidecar for the job's
// repositories and returns the result. Like Files and Board, these calls do not go over the server.

export const PullRequestToolName = z.enum(["list_pull_requests", "close_pull_request"]);
export type PullRequestToolName = z.infer<typeof PullRequestToolName>;

/** Most pull requests `list_pull_requests` returns per repository. */
export const PULL_REQUEST_LIST_MAX = 100;

/** Alias of one of the job's repositories; without it the job's only repository (error if there are several). */
const RepositoryAlias = z.string().min(1).max(100).optional();

/** Input of `list_pull_requests`. */
export const ListPullRequestsInput = z.object({
  repository: RepositoryAlias,
  state: z.enum(["open", "closed", "merged", "all"]).default("open"),
  limit: z.number().int().min(1).max(PULL_REQUEST_LIST_MAX).default(30),
});
export type ListPullRequestsInput = z.infer<typeof ListPullRequestsInput>;

/** Input of `close_pull_request`: closes without merging; the branch stays. */
export const ClosePullRequestInput = z.object({
  repository: RepositoryAlias,
  number: z.number().int().positive(),
  comment: z.string().min(1).max(2000).optional(),
});
export type ClosePullRequestInput = z.infer<typeof ClosePullRequestInput>;

export const PullRequestToolCall = z.discriminatedUnion("tool", [
  z.object({ tool: z.literal("list_pull_requests"), input: ListPullRequestsInput }),
  z.object({ tool: z.literal("close_pull_request"), input: ClosePullRequestInput }),
]);
export type PullRequestToolCall = z.infer<typeof PullRequestToolCall>;

/** A pull request as `gh pr list --json` reports it (the fields the agent needs). */
export const PullRequestSummary = z.object({
  number: z.number().int(),
  title: z.string(),
  state: z.string(),
  headRefName: z.string(),
  baseRefName: z.string(),
  url: z.string(),
  isDraft: z.boolean(),
  updatedAt: z.string(),
});
export type PullRequestSummary = z.infer<typeof PullRequestSummary>;

export const ListPullRequestsResult = z.object({
  tool: z.literal("list_pull_requests"),
  repository: z.string(),
  pullRequests: z.array(PullRequestSummary),
});
export type ListPullRequestsResult = z.infer<typeof ListPullRequestsResult>;

export const ClosePullRequestResult = z.object({ tool: z.literal("close_pull_request"), repository: z.string(), number: z.number().int() });
export type ClosePullRequestResult = z.infer<typeof ClosePullRequestResult>;
