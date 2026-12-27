import type {
  ChangeSetRepositoryReport,
  MergeChangeSetMessage,
  MergeOutcomeStatus,
  MergeRepositorySpec,
  MergeResultMessage,
  PrStatusMessage,
  RefreshChangeSetMessage,
} from "@orca/protocol";
import type { ExecResult } from "./container-exec.js";
import { errorText } from "./errors.js";
import type { GitSidecar } from "./git-sidecar.js";
import { type JobSender } from "./job-executor.js";
import { type PrCheck, classifyPr, ghRepoOfPullRequest, GhMergedPrView, GhPrView, parseGhJson, prMergeArgv, prMergedViewArgv, prViewArgv } from "./change-set-plan.js";
import type { Logger } from "./runner-manager.js";

const MAX_ERROR = 2000;
/**
 * GitHub computes the mergeability in the background, again after every push to the base branch (e.g. another change set was
 * merged a moment ago). Until then it answers "unknown"; the merge asks again this often before it gives up.
 */
const MERGEABILITY_RETRIES = 5;
const MERGEABILITY_RETRY_MS = 3000;

export interface ChangeSetExecutorOptions {
  /** Git sidecar: `gh` runs there with the host owner's login, without checkout and never in the agent's container. */
  readonly git: GitSidecar;
  readonly logger: Logger;
  /** Pause between two queries of an unknown mergeability; tests pass their own. */
  readonly wait?: (ms: number) => Promise<void>;
}

/** Result of querying a PR: the classification or the error from `gh`. */
interface PrView {
  readonly spec: MergeRepositorySpec;
  readonly check: PrCheck | undefined;
  readonly error: string | undefined;
}

/**
 * Runs the commands of a change set in the git sidecar (FR-MERGE-03/04, FR-CHAT-06): `gh pr view` for the state,
 * `gh pr merge` for the merge, each with `--repo` from the repository URL and without checkout. The merge runs with the
 * host owner's credentials (FR-REPO-03), which only the sidecar sees, never the agent's container. hello-orca first checks all PRs; only if all are mergeable is anything merged, and in order.
 * GitHub cannot perform merges across several repositories atomically: if a merge fails later, the host reports
 * `partially_merged` with the state per repository.
 */
export class ChangeSetExecutor {
  constructor(private readonly options: ChangeSetExecutorOptions) {}

  /** State of all PRs of a change set (`prStatus`); an error affects only the respective repository. */
  async refresh(message: RefreshChangeSetMessage, send: JobSender): Promise<void> {
    const views = await this.viewAll(message.repositories);
    const report: PrStatusMessage = {
      type: "prStatus",
      jobId: message.jobId,
      changeSetId: message.changeSetId,
      repositories: views.map(reportOf),
    };
    send(report);
  }

  /**
   * Merges the change set in the given order (`mergeResult`). All PRs are checked beforehand; if one is not
   * mergeable, nothing is merged. If a merge fails afterwards, the run ends there.
   */
  async merge(message: MergeChangeSetMessage, send: JobSender): Promise<void> {
    const ordered = [...message.repositories].sort((a, b) => a.mergeOrder - b.mergeOrder);
    const views = await this.viewAllDecided(ordered);

    const conflicts = views.filter((view) => view.check?.conflict === true);
    if (conflicts.length > 0) {
      send(
        resultOf(message, "conflict", `Merge conflict in: ${names(conflicts)}. Nothing was merged.`, views.map(reportOf)),
      );
      return;
    }
    const blocked = views.filter((view) => view.check?.blocker !== undefined || view.error !== undefined);
    if (blocked.length > 0) {
      const reasons = blocked.map((view) => `"${view.spec.alias}" ${view.check?.blocker ?? view.error ?? "is not mergeable"}`);
      send(resultOf(message, "failed", `Not mergeable: ${reasons.join("; ")}. Nothing was merged.`, views.map(reportOf)));
      return;
    }

    const reports = views.map(reportOf);
    let merged = 0;
    let failure: string | undefined;
    for (const [index, spec] of ordered.entries()) {
      const result = await this.run(spec, (repo) => prMergeArgv(repo, spec.prNumber, message.method)).catch((error: unknown) => errorText(error));
      if (typeof result === "string" || result.exitCode !== 0) {
        failure = `Merge of "${spec.alias}" failed${typeof result === "string" ? `: ${result}` : detail(result)}`;
        break;
      }
      merged += 1;
      const sha = await this.mergeCommitOf(spec);
      reports[index] = {
        alias: spec.alias,
        prState: "merged",
        mergeable: null,
        ...(sha === undefined ? {} : { mergeCommitSha: sha }),
      };
    }
    const status: MergeOutcomeStatus = failure === undefined ? "merged" : merged === 0 ? "failed" : "partially_merged";
    send(resultOf(message, status, failure === undefined ? undefined : clip(failure), reports));
    this.options.logger.info(`Change set ${message.changeSetId}: ${status} (${String(merged)} of ${String(ordered.length)} merged).`);
  }

  /** Query all PRs in order; an error on one PR does not stop querying the rest. */
  private async viewAll(repositories: readonly MergeRepositorySpec[]): Promise<PrView[]> {
    const views: PrView[] = [];
    for (const spec of repositories) {
      views.push(await this.viewOf(spec));
    }
    return views;
  }

  /** Like `viewAll`, but waits a moment for PRs whose mergeability GitHub is still computing. */
  private async viewAllDecided(repositories: readonly MergeRepositorySpec[]): Promise<PrView[]> {
    const wait = this.options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const views = await this.viewAll(repositories);
    for (let retry = 0; retry < MERGEABILITY_RETRIES && views.some(undecided); retry += 1) {
      await wait(MERGEABILITY_RETRY_MS);
      for (const [index, view] of views.entries()) {
        if (undecided(view)) {
          views[index] = await this.viewOf(view.spec);
        }
      }
    }
    return views;
  }

  private async viewOf(spec: MergeRepositorySpec): Promise<PrView> {
    try {
      const result = await this.run(spec, (repo) => prViewArgv(repo, spec.prNumber));
      if (result.exitCode !== 0) {
        return { spec, check: undefined, error: clip(`gh pr view failed${detail(result)}`) };
      }
      const view = parseGhJson(GhPrView, result.stdout);
      if (view === undefined) {
        return { spec, check: undefined, error: "gh returned an unexpected response." };
      }
      return { spec, check: classifyPr(view), error: undefined };
    } catch (error: unknown) {
      return { spec, check: undefined, error: clip(errorText(error)) };
    }
  }

  /** The merge commit of a merged PR; `undefined` if GitHub does not provide it or provides it in an unexpected form. */
  private async mergeCommitOf(spec: MergeRepositorySpec): Promise<string | undefined> {
    try {
      const result = await this.run(spec, (repo) => prMergedViewArgv(repo, spec.prNumber));
      const view = result.exitCode === 0 ? parseGhJson(GhMergedPrView, result.stdout) : undefined;
      if (view === undefined) {
        this.options.logger.warn(`Merge commit of "${spec.alias}" not determined.`);
        return undefined;
      }
      return view.mergeCommit?.oid;
    } catch (error: unknown) {
      this.options.logger.warn(`Merge commit of "${spec.alias}" not determined (${errorText(error)}).`);
      return undefined;
    }
  }

  /** Starts a `gh` command for the specification's repository in the git sidecar, as an argument list without a shell. */
  private run(spec: MergeRepositorySpec, argv: (repo: string) => readonly string[]): Promise<ExecResult> {
    const repo = ghRepoOfPullRequest(spec.url);
    if (repo === undefined) {
      return Promise.reject(new Error(`The address of the pull request of "${spec.alias}" does not have the form https://host/owner/repository/pull/<number>.`));
    }
    return this.options.git.start(undefined, argv(repo)).finished;
  }
}

/** The PR is open, but GitHub has not computed its mergeability yet. */
function undecided(view: PrView): boolean {
  return view.check?.prState === "open" && view.check.mergeable === null;
}

/** State of a repository as a report; errors and conflicts are flagged. */
function reportOf(view: PrView): ChangeSetRepositoryReport {
  const error = view.error;
  if (view.check === undefined) {
    return { alias: view.spec.alias, prState: "unknown", ...(error === undefined ? {} : { error }) };
  }
  return {
    alias: view.spec.alias,
    prState: view.check.conflict ? "conflict" : view.check.prState,
    mergeable: view.check.mergeable,
    checks: view.check.checks,
    ...(error === undefined ? {} : { error }),
  };
}

function resultOf(
  message: MergeChangeSetMessage,
  status: MergeOutcomeStatus,
  error: string | undefined,
  repositories: ChangeSetRepositoryReport[],
): MergeResultMessage {
  return {
    type: "mergeResult",
    jobId: message.jobId,
    changeSetId: message.changeSetId,
    status,
    ...(error === undefined ? {} : { error: clip(error) }),
    repositories,
  };
}

function names(views: readonly PrView[]): string {
  return views.map((view) => `"${view.spec.alias}"`).join(", ");
}

/** Short note from the output of a failed command. */
function detail(result: ExecResult): string {
  const text = result.stderr.trim() || result.stdout.trim();
  return text === "" ? ` (Code ${String(result.exitCode)})` : `: ${clip(text, 500)}`;
}

function clip(text: string, max = MAX_ERROR): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
