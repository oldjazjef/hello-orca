import type { AssignJobMessage, CancelJobMessage, HostJobFinalStatus, JobResultMessage, JobResultRepository, JobUsage, LoginProvider, RepositorySpec } from "@orca/protocol";
import { deniedHostsNote, type EgressView } from "./egress.js";
import { providerSecrets } from "./provider-plan.js";
import { type ContainerExec, type ExecOptions, type ExecProcess, type ExecResult } from "./container-exec.js";
import { errorText } from "./errors.js";
import type { GitSidecar } from "./git-sidecar.js";
import type { JobExecutorConfig } from "./job-config.js";
import { type AgentChannel, type AgentPaths, type JobExecutor, type JobSender } from "./job-executor.js";
import { type CliAdapter, type CliRunFacts, adapterFor } from "./cli-adapter.js";
import {
  addAllArgv,
  buildPrompt,
  CommitHash,
  commitArgv,
  commitSubject,
  compareUrlFor,
  CountOutput,
  fetchArgv,
  fetchBranchArgv,
  GhOpenPrList,
  ghAuthArgv,
  ghRepoOf,
  headArgv,
  isPushRejected,
  isGithubRemote,
  jobWorkDir,
  launchArgv,
  localBranchOf,
  mergeAbortArgv,
  markPublishedArgv,
  worktreeExistsArgv,
  wipExistsArgv,
  wipCommitArgv,
  saveWipArgv,
  mergeWipArgv,
  dropWipArgv,
  endLeftoversArgv,
  mergeBaseBranchArgv,
  mirrorSyncArgv,
  mkdirArgv,
  openPrOfBranchArgv,
  otherBaseBranches,
  ownCommitCountArgv,
  parsePullRequestUrl,
  pidFilePath,
  prCreateArgv,
  pruneArgv,
  pushArgv,
  rescueBranchName,
  remoteBranchExistsArgv,
  removeTreeArgv,
  repoPath,
  signalArgv,
  statusArgv,
  validateJob,
  worktreeAddArgv,
  worktreePath,
  worktreeRemoveArgv,
  workingDirectory,
  harnessOf,
  type LaunchOptions,
  projectEnv,
  secretValues,
  toolGroupsOf,
} from "./job-plan.js";
import { addCacheWrites, detectVerifyCommand, lateAnswerPrompt, maskSecrets, parseVerifyProbe, repairPrompt, roundLimitPrompt, UsageTally, verifyArgv, verifyCommandLabel, verifyProbeArgv } from "./harness-plan.js";
import { containerName, type Logger } from "./runner-manager.js";
import { parseGhJson } from "./change-set-plan.js";
import { KeyedMutex } from "./keyed-mutex.js";
import { detectLoginFailure, type JobLogins } from "./login-sync.js";
import { JobOutputBatcher } from "./output-batcher.js";
import { type FinalResult, LineSplitter, type UsageDelta } from "./stream-json.js";

type AbortKind = "cancel" | "timeout" | "turns" | "abandon";

/** State of a running job; `abortKind` is set as soon as cancellation, time limit or round limit was triggered. */
interface RunningJob {
  readonly runnerId: string;
  /** Resolves when the job's execution has ended. */
  done?: Promise<void>;
  readonly controller: AbortController;
  readonly maxTurns: number;
  abortKind: AbortKind | undefined;
}

interface JobContext {
  readonly job: AssignJobMessage;
  readonly container: string;
  readonly running: RunningJob;
  readonly batcher: JobOutputBatcher;
  /** State of the repositories; updated while publishing. */
  readonly repositories: JobResultRepository[];
  /** Start point per repository (commit after creating the worktree): what is added afterwards, the job contributed. */
  readonly startCommits: Map<string, string>;
}

/** How often a rejected push is retried after merging with the newer state. */
const PUSH_ATTEMPTS = 3;

interface Outcome {
  readonly status: HostJobFinalStatus;
  readonly error: string | undefined;
  readonly summary: string | undefined;
  /** The CLI was rejected by the provider: the job waits for a new sign-in instead of failing. */
  readonly loginRequired?: LoginProvider;
  /** The CLI has reached its usage limit; the server then puts the job back in the queue. */
  readonly usageLimit?: { readonly resetsAt: string | null };
  /** Consumption and session of the CLI so that the server stores them (also on a failure). */
  readonly usage?: JobUsage;
  readonly sessionId?: string;
  readonly verify?: NonNullable<JobResultMessage["verify"]>;
}

/** Result of the CLI's run (Claude or Codex) in the container. */
interface CliRun extends CliRunFacts {
  readonly usageLimit: boolean;
  readonly usageLimitResetsAt: Date | undefined;
  /** Session of the CLI in this run, as far as it named it. */
  readonly sessionId: string | undefined;
  /** Consumption of this run. */
  readonly usage: UsageDelta | undefined;
  /** Size of the conversation at the end of this run. */
  readonly contextTokens: number | undefined;
}

export interface DockerJobExecutorOptions {
  readonly exec: ContainerExec;
  /** Git sidecar: update mirror, push and `gh` with the host's credentials; never in the agent's container. */
  readonly git: GitSidecar;
  readonly config: JobExecutorConfig;
  readonly logger: Logger;
  /** Tool channel of the jobs to the runner MCP server (FR-MCP-01); opened per job and closed after the job. */
  readonly agents: AgentChannel;
  /** Logins of the CLIs: fresh into the runner before every job, report rejections. Without them the container's state stays. */
  readonly logins?: JobLogins;
  /** Name of the runner container for a runner ID; default is the naming convention of `orca-host`. */
  readonly containerOf?: (runnerId: string) => string;
  /** Network allowlist: address of the egress proxy per runner (for the browser) and the blocked hosts per job (note at the end of the job). */
  readonly egress?: EgressView;
}

const MAX_ERROR = 2000;
const LOGIN_LABELS: Readonly<Record<"claude" | "codex", string>> = { claude: "Claude", codex: "Codex" };
const MAX_SUMMARY = 8000;
const STDERR_TAIL_LINES = 5;

/**
 * Runs jobs in the runner container (FR-JOB-05..09, FR-MERGE-01, FR-AUD-02): create worktrees, start Claude headless,
 * stream the output, commit changes, push, create PR or comparison link and clean up the worktrees.
 * Every command runs as an argument list via `ContainerExec`; there is no shell string with user data.
 */
export class DockerJobExecutor implements JobExecutor {
  private readonly running = new Map<string, RunningJob>();
  private readonly completed = new Map<string, { runnerId: string; result: JobResultMessage }>();
  private readonly tasks = new Set<Promise<void>>();

  /** Serializes git commands on the shared repository (fetch, add/remove worktree, prune): otherwise parallel jobs collide on `.git/*.lock`. */
  private readonly repoLocks = new KeyedMutex();

  constructor(private readonly options: DockerJobExecutorOptions) {}

  /** Waits until all running jobs are finished and reported. */
  async drain(): Promise<void> {
    while (this.tasks.size > 0) {
      await Promise.all([...this.tasks]);
    }
  }

  assign(job: AssignJobMessage, send: JobSender): Promise<void> {
    // After a reconnect the server reassigns jobs not yet acknowledged: results are sent again, nothing runs twice.
    const done = this.completed.get(job.jobId);
    // A result from another runner is from an earlier attempt: the server queued the job again, it runs anew.
    if (done?.runnerId === job.runnerId) {
      send(done.result);
      return Promise.resolve();
    }
    if (this.running.has(job.jobId)) {
      return Promise.resolve();
    }
    const invalid = validateJob(job);
    if (invalid !== undefined) {
      this.complete(job, send, { type: "jobResult", jobId: job.jobId, status: "failed", error: invalid, repositories: [] });
      return Promise.resolve();
    }
    const running: RunningJob = { runnerId: job.runnerId, controller: new AbortController(), maxTurns: job.limits.maxTurns, abortKind: undefined };
    this.running.set(job.jobId, running);
    this.options.logger.info(`Job #${String(job.jobNumber)} is running (runner ${job.runnerId}).`);
    // An unexpected error must not end the daemon: it is logged, the job is then finished.
    const task = this.execute(job, send, running).catch((error: unknown) => {
      this.options.logger.error(`Job #${String(job.jobNumber)} aborted unexpectedly: ${errorText(error)}`);
      this.running.delete(job.jobId);
    });
    running.done = task;
    this.tasks.add(task);
    void task.then(() => {
      this.tasks.delete(task);
    });
    return Promise.resolve();
  }

  cancel(message: CancelJobMessage): Promise<void> {
    this.abort(message.jobId, "cancel");
    return Promise.resolve();
  }

  /**
   * The runner is about to be removed: ends its jobs without a result (the server has already queued them again) and
   * leaves the worktrees of writing jobs in place, so that their work can be saved.
   */
  async abandon(runnerId: string): Promise<void> {
    const ending: Promise<void>[] = [];
    for (const [jobId, running] of this.running) {
      if (running.runnerId === runnerId) {
        this.abort(jobId, "abandon");
        ending.push(running.done ?? Promise.resolve());
      }
    }
    await Promise.all(ending);
  }

  private abort(jobId: string, kind: AbortKind): void {
    const running = this.running.get(jobId);
    if (running === undefined || running.abortKind !== undefined) {
      return;
    }
    running.abortKind = kind;
    running.controller.abort();
  }

  private async execute(job: AssignJobMessage, send: JobSender, running: RunningJob): Promise<void> {
    const { config } = this.options;
    const secrets = [...secretValues(job), ...providerSecrets(job)];
    const batcher = new JobOutputBatcher({
      jobId: job.jobId,
      send,
      intervalMs: config.outputBatchIntervalMs,
      maxBytes: config.outputMaxBatchBytes,
      mask: (text) => maskSecrets(text, secrets),
    });
    const ctx: JobContext = {
      job,
      container: (this.options.containerOf ?? containerName)(job.runnerId),
      running,
      batcher,
      repositories: job.repositories.map((repository) => toEntry(repository.alias, job.branch, false, 0, undefined, undefined, undefined)),
      startCommits: new Map(),
    };
    // The time limit pauses while the agent waits for a human (question, review): at the deadline the waiting time is
    // added on and the timer is set again, until the job has really worked for `timeoutMs`.
    const startedAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const arm = (delay: number): void => {
      timer = setTimeout(() => {
        const remaining = startedAt + job.limits.timeoutMs + (this.options.agents.humanWaitMs?.(job.jobId) ?? 0) - Date.now();
        if (remaining > 0) {
          arm(remaining);
          return;
        }
        this.abort(job.jobId, "timeout");
      }, delay);
    };
    arm(job.limits.timeoutMs);
    send({ type: "jobStatus", jobId: job.jobId, status: "running" });

    const networkMark = await this.options.egress?.mark(job.runnerId).catch(() => undefined);
    const outcome = await this.runSafely(ctx);
    clearTimeout(timer);
    await this.options.logins?.collect(ctx.container);
    const abandoned = running.abortKind === "abandon";
    if (!abandoned || job.permissions.mode === "read_only" || job.coordinator === true) {
      // Cleaning up removes the worktree: keep what an unsuccessful run has made.
      if (!abandoned && outcome.status !== "succeeded" && keepsWork(job)) {
        await this.preserve(ctx, outcome.status !== "cancelled");
      }
      await this.cleanup(ctx);
    }
    await this.options.agents.close(job.jobId).catch((error: unknown) => {
      this.options.logger.warn(`Job #${String(job.jobNumber)}: tool channel not completely closed (${errorText(error)}).`);
    });
    if (networkMark !== undefined) {
      // Name blocked hosts so that a human can approve them in the "Network" plugin (even if the job failed).
      const note = deniedHostsNote((await this.options.egress?.deniedSince(job.runnerId, networkMark).catch(() => [])) ?? []);
      if (note !== undefined) {
        batcher.add("status", note);
      }
    }
    batcher.add(outcome.status === "failed" ? "error" : "status", outcomeText(outcome));
    batcher.flush();

    this.running.delete(job.jobId);
    if (abandoned) {
      this.options.logger.info(`Job #${String(job.jobNumber)} ended: its runner is being removed.`);
      return;
    }
    this.options.logger.info(`Job #${String(job.jobNumber)} finished: ${outcome.status}.`);
    this.complete(job, send, {
      type: "jobResult",
      jobId: job.jobId,
      status: outcome.status,
      repositories: ctx.repositories,
      ...(outcome.error === undefined ? {} : { error: clip(maskSecrets(outcome.error, secrets), MAX_ERROR) }),
      ...(outcome.summary === undefined ? {} : { summary: clip(maskSecrets(outcome.summary, secrets), MAX_SUMMARY) }),
      ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
      ...(outcome.sessionId === undefined ? {} : { sessionId: outcome.sessionId }),
      ...(outcome.verify === undefined ? {} : { verify: outcome.verify }),
      ...(outcome.loginRequired === undefined ? {} : { loginRequired: { provider: outcome.loginRequired } }),
      ...(outcome.usageLimit === undefined ? {} : { usageLimit: outcome.usageLimit }),
    });
  }

  /** Runs the job; exceptions become a result, a cancellation becomes `cancelled` or the time limit. */
  private async runSafely(ctx: JobContext): Promise<Outcome> {
    try {
      return await this.run(ctx);
    } catch (error: unknown) {
      return stoppedOutcome(ctx.running) ?? { status: "failed", error: errorText(error), summary: undefined };
    }
  }

  private async run(ctx: JobContext): Promise<Outcome> {
    // The CLI depends on the agent's capability; without a matching CLI nothing is created in the container.
    const adapter = adapterFor(ctx.job.capability);
    if (adapter === undefined) {
      return failed(`There is no CLI for the capability "${ctx.job.capability}" on this runner.`);
    }
    const harness = harnessOf(ctx.job);
    const paths = await this.options.agents.open(ctx.job.jobId, ctx.job.runnerId, toolGroupsOf(ctx.job), ctx.job.repositories, ctx.job.jobNumber);
    await this.options.logins?.prepare(ctx.container);
    await this.prepare(ctx);
    const resumeSessionId = adapter.resumesSessions && harness.resumeSessionId !== undefined ? await this.restoreSession(ctx, adapter, harness.resumeSessionId) : undefined;
    const tally = new UsageTally();
    const first = await this.runAnswered(ctx, adapter, paths, resumeSessionId === undefined ? {} : { resumeSessionId }, tally);
    let cli = first.cli;
    const withFacts = (outcome: Outcome): Outcome => ({ ...outcome, ...tally.facts() });
    if (first.broken !== undefined) {
      return withFacts(first.broken);
    }
    // An agent with mode `read_only` never commits or pushes (FR-JOB-05): its worktree is only cleaned up.
    if (ctx.job.permissions.mode === "read_only") {
      await this.markPublished(ctx);
      return withFacts({ status: "succeeded", error: undefined, summary: summaryOf(cli) });
    }
    let verify: Outcome["verify"];
    if (harness.verify !== undefined && ctx.job.coordinator !== true) {
      const verified = await this.verify(ctx, adapter, paths, harness.verify, cli, tally);
      if (verified.outcome !== undefined) {
        return withFacts(verified.outcome);
      }
      cli = verified.cli;
      verify = verified.report;
    }
    const summary = withVerifyNote(summaryOf(cli), verify);
    if (verify !== undefined && !verify.ok && harness.verify?.failIfRed === true) {
      const rounds = verify.repairRounds > 0 ? ` (after ${String(verify.repairRounds)} repair round${verify.repairRounds === 1 ? "" : "s"})` : "";
      return withFacts({ status: "failed", error: `The checks "${verify.command ?? "?"}" stayed red${rounds}.\n${verify.output}`, summary, verify });
    }
    await this.publish(ctx);
    const afterPublish = stoppedOutcome(ctx.running);
    if (afterPublish !== undefined) {
      return withFacts(afterPublish);
    }
    // An error before the push (commit, push) makes the job fail; a missing PR after a successful push does not.
    const brokenRepositories = ctx.repositories.filter((repository) => repository.error !== undefined && !repository.pushed);
    if (brokenRepositories.length > 0) {
      return withFacts(failed(`Publishing failed for: ${brokenRepositories.map((repository) => repository.alias).join(", ")}.`));
    }
    return withFacts({ status: "succeeded", error: undefined, summary, ...(verify === undefined ? {} : { verify }) });
  }

  /**
   * Runs the CLI. If the agent ends successfully although its question or review to a human is still open, the job keeps
   * waiting and the agent continues with the answer (same session, if the CLI can): otherwise successors and the merge
   * would start without the human's decision.
   *
   * If the CLI stops at its round limit, the same session continues once with the task to wrap up: otherwise everything
   * the agent has not finished would be lost with the worktree.
   */
  private async runAnswered(ctx: JobContext, adapter: CliAdapter, paths: AgentPaths, first: LaunchOptions, tally: UsageTally): Promise<{ readonly cli: CliRun; readonly broken: Outcome | undefined }> {
    let options = first;
    let wrappedUp = false;
    for (;;) {
      const cli = await this.runCli(ctx, adapter, paths, options);
      tally.add(cli);
      const broken = this.interpret(ctx, adapter, cli);
      if (broken !== undefined) {
        const atRoundLimit = cli.final?.subtype === "error_max_turns" && ctx.running.abortKind === undefined && broken.usageLimit === undefined && broken.loginRequired === undefined;
        if (atRoundLimit && !wrappedUp && adapter.resumesSessions && cli.sessionId !== undefined) {
          wrappedUp = true;
          ctx.batcher.add("status", `The round limit of ${String(ctx.job.limits.maxTurns)} rounds was reached; the agent gets one continuation to wrap up its work.`);
          options = { resumeSessionId: cli.sessionId, prompt: roundLimitPrompt(ctx.job.limits.maxTurns) };
          continue;
        }
        return { cli, broken };
      }
      const answer = await this.options.agents.lateAnswer?.(ctx.job.jobId, ctx.running.controller.signal);
      if (answer === undefined) {
        return { cli, broken: stoppedOutcome(ctx.running) };
      }
      ctx.batcher.add("status", "The answer has arrived after the agent had stopped waiting; it continues with it.");
      const prompt = lateAnswerPrompt(answer);
      options = adapter.resumesSessions && cli.sessionId !== undefined ? { resumeSessionId: cli.sessionId, prompt } : { prompt: `${buildPrompt(ctx.job)}\n\n${prompt}` };
    }
  }

  /**
   * Evaluates the CLI's run: cancellation, usage limit, expired login or error yield a result;
   * `undefined` if the run was successful.
   */
  private interpret(ctx: JobContext, adapter: CliAdapter, cli: CliRun): Outcome | undefined {
    const stopped = stoppedOutcome(ctx.running);
    if (stopped !== undefined) {
      return stopped;
    }
    // Only a run that did not end successfully counts as a usage limit: Claude also reports a rejected limit if it
    // then continues with another model or extra capacity.
    const unsuccessful = cli.exitCode !== 0 || cli.final?.isError !== false;
    // On a model provider, limits and rejected keys concern the provider, not the host's subscription and login: the job
    // simply fails with the CLI's message instead of blocking other jobs of the host.
    const onProvider = ctx.job.provider !== undefined;
    if (cli.usageLimit && unsuccessful && !onProvider) {
      // Still `failed` so that older servers treat the job as before; new servers put it back in the queue.
      return {
        status: "failed",
        error: "Usage limit reached: The CLI has reached its usage limit. The job continues as soon as capacity is available again.",
        summary: undefined,
        usageLimit: { resetsAt: cli.usageLimitResetsAt?.toISOString() ?? null },
      };
    }
    if (cli.exitCode !== 0 || cli.final?.isError === true) {
      const loginFailure = onProvider ? undefined : detectLoginFailure(adapter.name, [cli.final?.text, cli.stderrTail]);
      if (loginFailure !== undefined) {
        this.options.logins?.reject(adapter.name, loginFailure);
        return {
          status: "failed",
          error: `${LOGIN_LABELS[adapter.name]} is no longer signed in on this host (${loginFailure}). The job waits until the host's owner signs in again in hello-orca under "Hosts".`,
          summary: undefined,
          loginRequired: adapter.name,
        };
      }
      return failed(adapter.failure(cli, ctx.job.limits.maxTurns));
    }
    return undefined;
  }

  /**
   * "Resume session" plugin: the predecessor's session is in the runner (Claude: `~/.claude/projects/<working folder>/`,
   * Codex: `~/.codex/sessions/<date>/`). For Claude a follow-up task has a different working folder, so the session file is copied there. Returns the session if
   * it is still there, otherwise `undefined` (the job then starts fresh).
   */
  private async restoreSession(ctx: JobContext, adapter: CliAdapter, sessionId: string): Promise<string | undefined> {
    const result = await this.start(ctx.container, adapter.sessionRestoreArgv(sessionId, workingDirectory(ctx.job)), {}, ctx.running.controller.signal).catch(() => undefined);
    if (result?.exitCode === 0 && result.stdout.includes("ok")) {
      ctx.batcher.add("status", "Resuming the predecessor's session.");
      return sessionId;
    }
    ctx.batcher.add("status", "The predecessor's session no longer exists in the runner; the job starts fresh.");
    return undefined;
  }

  /**
   * "Verify loop" plugin: the checks (configured command or detected per repository) run in every worktree with changes.
   * If they are red, the agent gets up to `maxRepairRounds` repair rounds (with the previous run's session, if the CLI
   * can). Returns the state (`undefined` if nothing was checked) and the CLI's last run, or a result if a repair round
   * failed or the job was cancelled.
   */
  private async verify(
    ctx: JobContext,
    adapter: CliAdapter,
    paths: AgentPaths,
    config: NonNullable<ReturnType<typeof harnessOf>["verify"]>,
    first: CliRun,
    tally: UsageTally,
  ): Promise<{ readonly cli: CliRun; readonly report: Outcome["verify"]; readonly outcome?: Outcome }> {
    let cli = first;
    let rounds = 0;
    // Detected once per repository, so that the repair rounds check the same thing.
    const commands = new Map<string, string | undefined>();
    for (;;) {
      const run = await this.runVerify(ctx, config, commands);
      const label = run.label;
      const stopped = stoppedOutcome(ctx.running);
      if (stopped !== undefined) {
        return { cli, report: label === undefined ? undefined : { ok: false, repairRounds: rounds, output: run.failure ?? "", command: label }, outcome: stopped };
      }
      if (label === undefined) {
        ctx.batcher.add("status", "Verify loop: no checks found for the changed repositories (no command configured, nothing detected).");
        return { cli, report: undefined };
      }
      if (run.failure === undefined) {
        ctx.batcher.add("status", rounds === 0 ? `Checks "${label}" are green.` : `Checks "${label}" are green after ${String(rounds)} repair round${rounds === 1 ? "" : "s"}.`);
        return { cli, report: { ok: true, repairRounds: rounds, output: "", command: label } };
      }
      if (rounds >= config.maxRepairRounds) {
        ctx.batcher.add("error", `Checks "${label}" are red.`);
        return { cli, report: { ok: false, repairRounds: rounds, output: run.failure.slice(-4000), command: label } };
      }
      rounds += 1;
      ctx.batcher.add("status", `Checks "${label}" are red. Repair round ${String(rounds)} of ${String(config.maxRepairRounds)}.`);
      const prompt = repairPrompt(label, run.failure, rounds, config.maxRepairRounds);
      const options: LaunchOptions =
        adapter.resumesSessions && cli.sessionId !== undefined ? { resumeSessionId: cli.sessionId, prompt } : { prompt: `${buildPrompt(ctx.job)}\n\n${prompt}` };
      const repaired = await this.runAnswered(ctx, adapter, paths, options, tally);
      cli = repaired.cli;
      if (repaired.broken !== undefined) {
        return { cli, report: { ok: false, repairRounds: rounds, output: run.failure.slice(-4000), command: label }, outcome: repaired.broken };
      }
    }
  }

  /**
   * Runs the checks in every worktree with changes. `label`: what ran (for report and prompt; `undefined` if nothing
   * ran), `failure`: the output of the red runs (`undefined` if all are green).
   */
  private async runVerify(
    ctx: JobContext,
    config: { readonly command: string | null; readonly timeoutSec: number },
    commands: Map<string, string | undefined>,
  ): Promise<{ readonly label: string | undefined; readonly failure: string | undefined }> {
    const failures: string[] = [];
    const labels: string[] = [];
    const several = ctx.job.repositories.length > 1;
    for (const repository of ctx.job.repositories) {
      const worktree = worktreePath(ctx.job.jobNumber, repository.alias);
      const changed = await this.hasChanges(ctx, repository.alias, worktree);
      if (!changed) {
        continue;
      }
      const command = config.command ?? (commands.has(repository.alias) ? commands.get(repository.alias) : await this.detectChecks(ctx, repository.alias, worktree));
      commands.set(repository.alias, command);
      if (command === undefined) {
        continue;
      }
      const shown = config.command ?? verifyCommandLabel(command);
      labels.push(several ? `[${repository.alias}] ${shown}` : shown);
      const result = await this.start(ctx.container, verifyArgv(command, config.timeoutSec), { cwd: worktree, env: projectEnv(ctx.job) }, ctx.running.controller.signal);
      if (result.exitCode !== 0) {
        const output = `${result.stdout}\n${result.stderr}`.trim();
        const timeout = result.exitCode === 124 ? `Time limit of ${String(config.timeoutSec)} seconds exceeded.\n` : "";
        failures.push(`${several ? `[${repository.alias}] ` : ""}Code ${String(result.exitCode)}. ${timeout}${output.slice(-3000)}`);
      }
    }
    const label = labels.length === 0 ? undefined : [...new Set(labels)].join("; ");
    return { label, failure: failures.length === 0 ? undefined : failures.join("\n\n") };
  }

  /** Detects the checks of a repository from its files; `undefined` if nothing fits (or the probe fails). */
  private async detectChecks(ctx: JobContext, alias: string, worktree: string): Promise<string | undefined> {
    const probe = await this.start(ctx.container, verifyProbeArgv(), { cwd: worktree }, ctx.running.controller.signal).catch(() => undefined);
    if (probe?.exitCode !== 0) {
      return undefined;
    }
    const command = detectVerifyCommand(parseVerifyProbe(probe.stdout));
    if (command !== undefined) {
      ctx.batcher.add("status", `Verify loop: detected checks for "${alias}": ${verifyCommandLabel(command)}`);
    }
    return command;
  }

  /** Did the job change anything in this repository (uncommitted or own commits)? */
  private async hasChanges(ctx: JobContext, alias: string, worktree: string): Promise<boolean> {
    const status = await this.start(ctx.container, statusArgv(worktree), {}, ctx.running.controller.signal);
    if (status.stdout.trim() !== "") {
      return true;
    }
    const start = ctx.startCommits.get(alias);
    if (start === undefined) {
      return false;
    }
    const counted = CountOutput.safeParse((await this.start(ctx.container, ownCommitCountArgv(worktree, start), {}, ctx.running.controller.signal)).stdout);
    return counted.success && counted.data > 0;
  }

  /**
   * Create worktrees: per repository `git fetch origin` and `git worktree add -B orca/job-<n> … origin/<start>`. The start is
   * the job's branch if it already exists on `origin` (plan, follow-up task, conflict job: the job continues the
   * existing pull request), otherwise the default branch. Afterwards the predecessors' branches are merged.
   */
  private async prepare(ctx: JobContext): Promise<void> {
    const { job } = ctx;
    // A worktree left behind (e.g. the host daemon ended during the run) may hold work: commit it before removing it.
    if (keepsWork(job)) {
      for (const repository of job.repositories) {
        const worktree = worktreePath(job.jobNumber, repository.alias);
        const leftover = await this.start(ctx.container, worktreeExistsArgv(worktree), {}, ctx.running.controller.signal);
        if (leftover.exitCode === 0) {
          await this.commitWip(ctx, worktree).catch((error: unknown) => {
            this.options.logger.warn(`Job #${String(job.jobNumber)}: leftover work not saved (${errorText(error)}).`);
          });
        }
      }
    }
    // Remove leftovers of an earlier, aborted run, otherwise `-B` fails on an occupied branch.
    await this.mustRun(ctx, removeTreeArgv(jobWorkDir(job.jobNumber)), "Cleanup");
    for (const repository of job.repositories) {
      await this.withRepoLock(ctx, repository.alias, () => this.mustRun(ctx, pruneArgv(repoPath(repository.alias)), `Git state of "${repository.alias}"`));
    }
    await this.mustRun(ctx, mkdirArgv(jobWorkDir(job.jobNumber)), "Working folder");
    for (const repository of job.repositories) {
      const repo = repoPath(repository.alias);
      const worktree = worktreePath(job.jobNumber, repository.alias);
      const existing = await this.withRepoLock(ctx, repository.alias, async () => {
        await this.syncMirror(ctx, repository);
        await this.mustRun(ctx, fetchArgv(repo), `Fetch of "${repository.alias}"`);
        const published = await this.remoteBranchExists(ctx, repo, job.branch);
        if (job.existingBranch === true && !published) {
          throw new Error(`The branch "${job.branch}" is missing in the repository "${repository.alias}".`);
        }
        const startPoint = published ? job.branch : repository.defaultBranch;
        await this.mustRun(ctx, worktreeAddArgv(repo, localBranchOf(job), worktree, startPoint), `Worktree for "${repository.alias}"`);
        // Which predecessor branches exist in this repository? (Check after the fetch; missing ones are skipped.)
        const found: string[] = [];
        if (job.existingBranch !== true) {
          for (const base of otherBaseBranches(job)) {
            if (await this.remoteBranchExists(ctx, repo, base)) {
              found.push(base);
            }
          }
        }
        return found;
      });
      for (const base of existing) {
        const merge = await this.start(ctx.container, mergeBaseBranchArgv(worktree, base), {}, ctx.running.controller.signal);
        if (merge.exitCode !== 0) {
          await this.start(ctx.container, mergeAbortArgv(worktree), {}, undefined).catch(() => undefined);
          throw new Error(`The predecessor job's branch "${base}" cannot be merged into "${job.branch}" in the repository "${repository.alias}" without a conflict${detail(merge)}`);
        }
      }
      const head = CommitHash.safeParse((await this.mustRun(ctx, headArgv(worktree), `Start point of "${repository.alias}"`)).stdout);
      if (!head.success) {
        throw new Error(`The start point of "${repository.alias}" is not a valid commit.`);
      }
      ctx.startCommits.set(repository.alias, head.data);
      // After the start point, so that the saved commits count as the job's own and get published.
      await this.mergeRescued(ctx, repo, worktree, repository.alias);
      await this.mergeWip(ctx, repo, worktree, repository.alias);
    }
  }

  /** Continues with the work a removed runner saved for this job; a conflict leaves the branch for a human or the agent. */
  private async mergeRescued(ctx: JobContext, repo: string, worktree: string, alias: string): Promise<void> {
    const branch = rescueBranchName(ctx.job.projectId, ctx.job.jobNumber);
    if (!(await this.remoteBranchExists(ctx, repo, branch))) {
      return;
    }
    const merge = await this.start(ctx.container, mergeBaseBranchArgv(worktree, branch), {}, ctx.running.controller.signal);
    if (merge.exitCode === 0) {
      ctx.batcher.add("status", `Continuing with the work saved from a removed runner ("${alias}").`);
      return;
    }
    await this.start(ctx.container, mergeAbortArgv(worktree), {}, undefined).catch(() => undefined);
    ctx.batcher.add("status", `Work saved from a removed runner is on the branch "${branch}" ("${alias}"); it could not be merged.`);
  }

  /** Continues with what an earlier run of this job on this runner had done. */
  private async mergeWip(ctx: JobContext, repo: string, worktree: string, alias: string): Promise<void> {
    const { jobNumber } = ctx.job;
    const found = await this.start(ctx.container, wipExistsArgv(repo, jobNumber), {}, ctx.running.controller.signal);
    if (found.exitCode !== 0) {
      return;
    }
    const merge = await this.start(ctx.container, mergeWipArgv(worktree, jobNumber), {}, ctx.running.controller.signal);
    if (merge.exitCode === 0) {
      ctx.batcher.add("status", `Continuing with the work of the interrupted run ("${alias}").`);
      return;
    }
    await this.start(ctx.container, mergeAbortArgv(worktree), {}, undefined).catch(() => undefined);
    ctx.batcher.add("status", `The work of the interrupted run could not be merged ("${alias}").`);
  }

  /** Commits everything in the worktree and remembers it for the next run. */
  private async commitWip(ctx: JobContext, worktree: string): Promise<void> {
    const run = async (argv: readonly string[]): Promise<ExecResult> => {
      const result = await this.start(ctx.container, argv, {}, undefined);
      if (result.exitCode !== 0) {
        throw new Error(`${argv.slice(3, 5).join(" ")} failed${detail(result)}`);
      }
      return result;
    };
    if ((await run(statusArgv(worktree))).stdout.trim() !== "") {
      await run(addAllArgv(worktree));
      await run(wipCommitArgv(worktree, ctx.job.commitTrailer));
    }
    await run(saveWipArgv(worktree, ctx.job.jobNumber));
  }

  /**
   * The run ends without publishing: commits its work for the next run on this runner and, unless cancelled, pushes it
   * to the rescue branch so that a run on another runner gets it too and a human can reach it.
   */
  private async preserve(ctx: JobContext, push: boolean): Promise<void> {
    const { job } = ctx;
    for (const [index, repository] of job.repositories.entries()) {
      const start = ctx.startCommits.get(repository.alias);
      if (start === undefined || ctx.repositories[index]?.pushed === true) {
        continue;
      }
      const worktree = worktreePath(job.jobNumber, repository.alias);
      try {
        const dirty = (await this.start(ctx.container, statusArgv(worktree), {}, undefined)).stdout.trim() !== "";
        const count = CountOutput.safeParse((await this.start(ctx.container, ownCommitCountArgv(worktree, start), {}, undefined)).stdout);
        if (!dirty && count.success && count.data === 0) {
          continue;
        }
        await this.commitWip(ctx, worktree);
        if (!push) {
          continue;
        }
        const branch = rescueBranchName(job.projectId, job.jobNumber);
        const result = await this.options.git.start(job.runnerId, pushArgv(job.jobNumber, repository.alias, repository.url, branch)).finished;
        if (result.exitCode === 0) {
          ctx.batcher.add("status", `The unfinished work is saved on the branch "${branch}" ("${repository.alias}").`);
        } else {
          this.options.logger.warn(`Job #${String(job.jobNumber)}: unfinished work of "${repository.alias}" not pushed${detail(result)}`);
        }
      } catch (error: unknown) {
        this.options.logger.warn(`Job #${String(job.jobNumber)}: unfinished work of "${repository.alias}" not saved (${errorText(error)}).`);
      }
    }
  }

  private async remoteBranchExists(ctx: JobContext, repo: string, branch: string): Promise<boolean> {
    const check = await this.start(ctx.container, remoteBranchExistsArgv(repo, branch), {}, ctx.running.controller.signal);
    return check.exitCode === 0;
  }

  /**
   * Updates the repository's mirror in the git sidecar (with the host's credentials). The agent then fetches via
   * `git fetch origin` from the mirror; it never gets to the network login itself.
   */
  private async syncMirror(ctx: JobContext, repository: RepositorySpec): Promise<void> {
    await this.mustGit(ctx, mirrorSyncArgv(repository.alias, repository.url, repository.defaultBranch), `Mirror update of "${repository.alias}"`);
  }

  /** Runs `task` as long as no other job in the same container runs git commands on the same repository. */
  private withRepoLock<T>(ctx: JobContext, alias: string, task: () => Promise<T>): Promise<T> {
    return this.repoLocks.run(`${ctx.container}\0${repoPath(alias)}`, task);
  }

  /** Starts the CLI headless and streams its output; on cancellation, time limit or round limit the process in the container is terminated. */
  private async runCli(ctx: JobContext, adapter: CliAdapter, paths: AgentPaths, launchOptions: LaunchOptions = {}): Promise<CliRun> {
    const { job, container, batcher, running } = ctx;
    const pidFile = pidFilePath(job.jobNumber);
    const proxyUrl = this.options.egress?.proxyUrlOf(job.runnerId);
    const launch = adapter.launch(job, paths, proxyUrl === undefined ? launchOptions : { ...launchOptions, proxyUrl });
    const parser = adapter.createParser();
    const splitter = new LineSplitter();
    const stderrSplitter = new LineSplitter();
    const stderr: string[] = [];
    const seen: { final: FinalResult | undefined; usageLimit: boolean; usageLimitResetsAt: Date | undefined; turns: number; sessionId: string | undefined; usage: UsageDelta | undefined; contextTokens: number | undefined } = {
      final: undefined,
      usageLimit: false,
      usageLimitResetsAt: undefined,
      turns: 0,
      sessionId: undefined,
      usage: undefined,
      contextTokens: undefined,
    };

    const handleLine = (line: string): void => {
      const parsed = parser.parseLine(line);
      for (const chunk of parsed.chunks) {
        batcher.add(chunk.kind, chunk.text);
      }
      if (parsed.final !== undefined) {
        seen.final = parsed.final;
      }
      seen.sessionId = parsed.sessionId ?? seen.sessionId;
      if (parsed.usage !== undefined) {
        const before = seen.usage;
        seen.usage = {
          inputTokens: (before?.inputTokens ?? 0) + parsed.usage.inputTokens,
          outputTokens: (before?.outputTokens ?? 0) + parsed.usage.outputTokens,
          cacheTokens: (before?.cacheTokens ?? 0) + parsed.usage.cacheTokens,
          cacheWriteTokens: addCacheWrites(before?.cacheWriteTokens, parsed.usage.cacheWriteTokens),
          ...(before?.costUsd === undefined && parsed.usage.costUsd === undefined ? {} : { costUsd: (before?.costUsd ?? 0) + (parsed.usage.costUsd ?? 0) }),
        };
      }
      seen.contextTokens = parsed.contextTokens ?? seen.contextTokens;
      seen.usageLimit ||= parsed.usageLimit;
      seen.usageLimitResetsAt = parsed.usageLimitResetsAt ?? seen.usageLimitResetsAt;
      if (parsed.turnStarted === true) {
        seen.turns += 1;
        // The CLI does not enforce the round limit itself (Codex): hello-orca aborts as soon as it is exceeded.
        if (!adapter.enforcesTurnLimit && seen.turns > job.limits.maxTurns) {
          this.abort(job.jobId, "turns");
        }
      }
    };
    const handleStderr = (line: string): void => {
      if (line.trim() === "") {
        return;
      }
      stderr.push(line);
      const { chunk, usageLimit, usageLimitResetsAt } = adapter.classifyStderr(line);
      batcher.add(chunk.kind, chunk.text);
      seen.usageLimit ||= usageLimit;
      seen.usageLimitResetsAt = usageLimitResetsAt ?? seen.usageLimitResetsAt;
    };

    const options: ExecOptions = {
      cwd: workingDirectory(job),
      env: launch.env,
      onStdout: (text) => {
        for (const line of splitter.push(text)) {
          handleLine(line);
        }
      },
      onStderr: (text) => {
        for (const line of stderrSplitter.push(text)) {
          handleStderr(line);
        }
      },
    };
    const proc = this.options.exec.start(container, launchArgv(pidFile, launch.argv), options);
    const signal = running.controller.signal;
    const stop = (): void => {
      void this.terminate(ctx, pidFile, proc);
    };
    if (signal.aborted) {
      stop();
    }
    signal.addEventListener("abort", stop, { once: true });
    let result: ExecResult;
    try {
      result = await proc.finished;
    } finally {
      signal.removeEventListener("abort", stop);
    }
    for (const line of splitter.flush()) {
      handleLine(line);
    }
    for (const line of stderrSplitter.flush()) {
      handleStderr(line);
    }
    return {
      exitCode: result.exitCode,
      final: seen.final,
      usageLimit: seen.usageLimit,
      usageLimitResetsAt: seen.usageLimitResetsAt,
      stderrTail: stderr.slice(-STDERR_TAIL_LINES).join("\n"),
      sessionId: seen.sessionId,
      usage: seen.usage,
      contextTokens: seen.contextTokens,
    };
  }

  /** SIGTERM to the process in the container, SIGKILL after `killGraceMs`; the client process is terminated as well. */
  private async terminate(ctx: JobContext, pidFile: string, proc: ExecProcess): Promise<void> {
    await quiet(this.options.exec.start(ctx.container, signalArgv(pidFile, "TERM")).finished);
    const timer = setTimeout(() => {
      proc.kill();
      void quiet(this.options.exec.start(ctx.container, signalArgv(pidFile, "KILL")).finished);
    }, this.options.config.killGraceMs);
    await quiet(proc.finished);
    clearTimeout(timer);
  }

  /**
   * Commit, push and PR or comparison link per repository with own commits (FR-MERGE-01). A job without own commits
   * (e.g. a pure check) pushes nothing and opens no PR. Errors affect only this repository.
   */
  private async publish(ctx: JobContext): Promise<void> {
    const { job, repositories } = ctx;
    let githubReady: boolean | undefined;
    for (const [index, repository] of job.repositories.entries()) {
      if (ctx.running.controller.signal.aborted) {
        return;
      }
      const worktree = worktreePath(job.jobNumber, repository.alias);
      let pushed = false;
      let commitCount = 0;
      try {
        const status = await this.mustRun(ctx, statusArgv(worktree), `Status of "${repository.alias}"`);
        if (status.stdout.trim() !== "") {
          await this.mustRun(ctx, addAllArgv(worktree), `git add ("${repository.alias}")`);
          await this.mustRun(ctx, commitArgv(worktree, commitSubject(job), job.commitTrailer), `Commit ("${repository.alias}")`);
        }
        const start = ctx.startCommits.get(repository.alias);
        if (start === undefined) {
          throw new Error(`The start point of "${repository.alias}" is unknown.`);
        }
        const counted = CountOutput.safeParse((await this.mustRun(ctx, ownCommitCountArgv(worktree, start), "Counting commits")).stdout);
        if (!counted.success) {
          throw new Error(`The commit count of "${repository.alias}" is invalid.`);
        }
        commitCount = counted.data;
        if (commitCount === 0) {
          await this.markPublished(ctx, worktree);
          repositories[index] = toEntry(repository.alias, job.branch, false, 0, undefined, undefined, undefined);
          continue;
        }
        const pushError = await this.pushWithRetry(ctx, repository, worktree);
        if (pushError !== undefined) {
          repositories[index] = toEntry(repository.alias, job.branch, false, commitCount, undefined, undefined, pushError);
          continue;
        }
        pushed = true;
        await this.markPublished(ctx, worktree);
        let pullRequestUrl: string | undefined;
        let prError: string | undefined;
        if (isGithubRemote(repository)) {
          githubReady ??= await this.ghReady(ctx);
          if (githubReady) {
            const pr = await this.pullRequestFor(ctx, repository);
            pullRequestUrl = pr.url;
            prError = pr.error;
          }
        }
        const compareUrl = pullRequestUrl === undefined ? compareUrlFor(repository.url, repository.defaultBranch, job.branch) : undefined;
        repositories[index] = toEntry(repository.alias, job.branch, true, commitCount, pullRequestUrl, compareUrl, prError);
      } catch (error: unknown) {
        repositories[index] = toEntry(repository.alias, job.branch, pushed, commitCount, undefined, undefined, errorText(error));
      }
    }
  }

  /** Best effort: without the mark the work is at most saved once more when the runner is removed. */
  private async markPublished(ctx: JobContext, only?: string): Promise<void> {
    const worktrees = only === undefined ? ctx.job.repositories.map((repository) => worktreePath(ctx.job.jobNumber, repository.alias)) : [only];
    for (const worktree of worktrees) {
      await this.start(ctx.container, markPublishedArgv(worktree, ctx.job.jobNumber), {}, undefined).catch(() => undefined);
      await this.start(ctx.container, dropWipArgv(worktree, ctx.job.jobNumber), {}, undefined).catch(() => undefined);
    }
  }

  /**
   * Pushes `HEAD` as the job's branch. If a parallel job of the same plan has meanwhile pushed to the same branch, its
   * state is merged and pushed again. Returns the error message or `undefined` on success.
   */
  private async pushWithRetry(ctx: JobContext, repository: RepositorySpec, worktree: string): Promise<string | undefined> {
    const { job } = ctx;
    const { alias } = repository;
    for (let attempt = 1; ; attempt += 1) {
      const push = await this.startGit(ctx, pushArgv(job.jobNumber, alias, repository.url, job.branch));
      if (push.exitCode === 0) {
        return undefined;
      }
      if (attempt >= PUSH_ATTEMPTS || !isPushRejected(push.stderr)) {
        return `Push failed${detail(push)}`;
      }
      await this.withRepoLock(ctx, alias, async () => {
        await this.syncMirror(ctx, repository);
        await this.mustRun(ctx, fetchBranchArgv(repoPath(alias), job.branch), `Fetch of "${job.branch}"`);
      });
      const merge = await this.start(ctx.container, mergeBaseBranchArgv(worktree, job.branch), {}, ctx.running.controller.signal);
      if (merge.exitCode !== 0) {
        await this.start(ctx.container, mergeAbortArgv(worktree), {}, undefined).catch(() => undefined);
        return `Push failed: "${job.branch}" now has changes from another job that cannot be merged without a conflict${detail(merge)}`;
      }
    }
  }

  private async ghReady(ctx: JobContext): Promise<boolean> {
    const result = await this.startGit(ctx, ghAuthArgv()).catch(() => undefined);
    return result?.exitCode === 0;
  }

  /**
   * The PR for the job's branch: if there is already an open one (earlier job of the same plan, follow-up task, conflict job),
   * the push updates it, and here only its address is read. Otherwise it is created.
   */
  private async pullRequestFor(ctx: JobContext, repository: RepositorySpec): Promise<{ url: string | undefined; error: string | undefined }> {
    const { job } = ctx;
    const repo = ghRepoOf(repository.url);
    if (repo === undefined) {
      return { url: undefined, error: "Pull request could not be created: the repository URL does not have the form owner/repository." };
    }
    const listed = await this.startGit(ctx, openPrOfBranchArgv(repo, job.branch));
    const open = listed.exitCode === 0 ? parseGhJson(GhOpenPrList, listed.stdout) : undefined;
    const existing = open?.[0];
    if (existing !== undefined) {
      return { url: existing.url, error: undefined };
    }
    const body = `Orca-Job #${String(job.jobNumber)}\n\nTask:\n${job.prompt.instruction}`;
    const result = await this.startGit(ctx, prCreateArgv(repo, job.branch, repository.defaultBranch, commitSubject(job), body));
    if (result.exitCode !== 0) {
      return { url: undefined, error: `Pull request could not be created${detail(result)}` };
    }
    const url = parsePullRequestUrl(result.stdout);
    return url === undefined ? { url: undefined, error: "gh did not output a pull request address." } : { url, error: undefined };
  }

  /** Ends leftover processes and cleans up the worktrees; the branch stays (FR-JOB-05). Runs even after cancellation, hence without an abort signal. */
  private async cleanup(ctx: JobContext): Promise<void> {
    const { job, container } = ctx;
    const runLogged = async (argv: readonly string[]): Promise<void> => {
      const result = await this.start(container, argv, {}, undefined).catch((error: unknown) => errorText(error));
      if (typeof result === "string" || result.exitCode !== 0) {
        this.options.logger.warn(`Job #${String(job.jobNumber)}: cleanup incomplete (${argv.slice(0, 4).join(" ")}).`);
      }
    };
    await runLogged(endLeftoversArgv(jobWorkDir(job.jobNumber)));
    for (const repository of job.repositories) {
      await this.withRepoLock(ctx, repository.alias, async () => {
        await runLogged(worktreeRemoveArgv(repoPath(repository.alias), worktreePath(job.jobNumber, repository.alias)));
        await runLogged(pruneArgv(repoPath(repository.alias)));
      });
    }
    await runLogged(removeTreeArgv(jobWorkDir(job.jobNumber)));
    await runLogged(["rm", "-f", "--", pidFilePath(job.jobNumber)]);
  }

  private async mustRun(ctx: JobContext, argv: readonly string[], label: string): Promise<ExecResult> {
    const result = await this.start(ctx.container, argv, {}, ctx.running.controller.signal);
    if (result.exitCode !== 0) {
      throw new Error(`${label} failed${detail(result)}`);
    }
    return result;
  }

  /** Like `mustRun`, but in the git sidecar (`orca-git`) instead of the agent's container. */
  private async mustGit(ctx: JobContext, argv: readonly string[], label: string): Promise<ExecResult> {
    const result = await this.startGit(ctx, argv);
    if (result.exitCode !== 0) {
      throw new Error(`${label} failed${detail(result)}`);
    }
    return result;
  }

  /** Starts `orca-git` in a short-lived sidecar with the runner's volumes; cancelling the job ends the sidecar. */
  private startGit(ctx: JobContext, argv: readonly string[]): Promise<ExecResult> {
    return this.attach(this.options.git.start(argv[0] === "gh" ? undefined : ctx.job.runnerId, argv), ctx.running.controller.signal);
  }

  /** Starts a command; on an abort signal the local client is terminated (the caller terminates the process in the container). */
  private start(container: string, argv: readonly string[], options: ExecOptions, signal: AbortSignal | undefined): Promise<ExecResult> {
    return this.attach(this.options.exec.start(container, argv, options), signal);
  }

  private attach(proc: ExecProcess, signal: AbortSignal | undefined): Promise<ExecResult> {
    if (signal === undefined) {
      return proc.finished;
    }
    const kill = (): void => {
      proc.kill();
    };
    if (signal.aborted) {
      kill();
    }
    signal.addEventListener("abort", kill, { once: true });
    return proc.finished.finally(() => {
      signal.removeEventListener("abort", kill);
    });
  }

  private complete(job: AssignJobMessage, send: JobSender, result: JobResultMessage): void {
    // If the job waits for a sign-in or the usage limit, the server reassigns it afterwards: then it should really run again.
    if (result.loginRequired !== undefined || result.usageLimit !== undefined) {
      send(result);
      return;
    }
    this.completed.set(job.jobId, { runnerId: job.runnerId, result });
    if (this.completed.size > this.options.config.completedMemory) {
      const oldest = this.completed.keys().next();
      if (oldest.done !== true) {
        this.completed.delete(oldest.value);
      }
    }
    send(result);
  }
}

/** Whether the job's changes are meant to be published (agents that only read and the coordinator never commit). */
function keepsWork(job: AssignJobMessage): boolean {
  return job.permissions.mode !== "read_only" && job.coordinator !== true;
}

function toEntry(
  alias: string,
  branch: string,
  pushed: boolean,
  commitCount: number,
  pullRequestUrl: string | undefined,
  compareUrl: string | undefined,
  error: string | undefined,
): JobResultRepository {
  return {
    alias,
    branch,
    pushed,
    commitCount,
    ...(pullRequestUrl === undefined ? {} : { pullRequestUrl }),
    ...(compareUrl === undefined ? {} : { compareUrl }),
    ...(error === undefined ? {} : { error: clip(error, MAX_ERROR) }),
  };
}

/** Final report of the CLI, if the run was successful. */
function summaryOf(cli: CliRun): string | undefined {
  return cli.final?.isError === false ? cli.final.text : undefined;
}

/** Appends the checks' result to the report so that it is in the thread. */
function withVerifyNote(summary: string | undefined, verify: Outcome["verify"]): string | undefined {
  if (verify === undefined) {
    return summary;
  }
  const command = verify.command ?? "?";
  const rounds = verify.repairRounds === 0 ? "" : ` after ${String(verify.repairRounds)} repair round${verify.repairRounds === 1 ? "" : "s"}`;
  const note = verify.ok ? `✓ Checks "${command}" are green${rounds}.` : `⚠ Checks "${command}" stayed red${rounds}. Please check before merging.\n\n\`\`\`\n${verify.output.slice(-1500)}\n\`\`\``;
  return summary === undefined || summary.trim() === "" ? note : `${summary}\n\n${note}`;
}

function failed(error: string): Outcome {
  return { status: "failed", error, summary: undefined };
}

function stoppedOutcome(running: RunningJob): Outcome | undefined {
  switch (running.abortKind) {
    case undefined:
      return undefined;
    case "abandon":
    case "cancel":
      return { status: "cancelled", error: undefined, summary: undefined };
    case "timeout":
      return failed("The job's time limit was exceeded.");
    case "turns":
      return failed(`The round limit of ${String(running.maxTurns)} rounds was reached.`);
  }
}

function outcomeText(outcome: Outcome): string {
  switch (outcome.status) {
    case "succeeded":
      return "Job completed successfully.";
    case "cancelled":
      return "Job cancelled.";
    case "failed":
      return outcome.error ?? "Job failed.";
  }
}

/** Short note from the output of a failed command. */
function detail(result: ExecResult): string {
  const text = result.stderr.trim() || result.stdout.trim();
  return text === "" ? ` (Code ${String(result.exitCode)})` : `: ${clip(text, 500)}`;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function quiet(promise: Promise<unknown>): Promise<void> {
  return promise.then(
    () => undefined,
    () => undefined,
  );
}
