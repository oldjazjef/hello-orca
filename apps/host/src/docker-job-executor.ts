import type { AssignJobMessage, CancelJobMessage, HostJobFinalStatus, JobResultMessage, JobResultRepository, JobUsage, LoginProvider, RepositorySpec } from "@orca/protocol";
import { deniedHostsNote, type EgressView } from "./egress.js";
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
import { claudeSessionCopyArgv, maskSecrets, repairPrompt, UsageTally, verifyArgv } from "./harness-plan.js";
import { containerName, type Logger } from "./runner-manager.js";
import { parseGhJson } from "./change-set-plan.js";
import { KeyedMutex } from "./keyed-mutex.js";
import { detectLoginFailure, type JobLogins } from "./login-sync.js";
import { JobOutputBatcher } from "./output-batcher.js";
import { type FinalResult, LineSplitter, type UsageDelta } from "./stream-json.js";

type AbortKind = "cancel" | "timeout" | "turns";

/** Zustand eines laufenden Jobs; `abortKind` ist gesetzt, sobald Abbruch, Zeit- oder Rundenlimit ausgelöst wurde. */
interface RunningJob {
  readonly controller: AbortController;
  readonly maxTurns: number;
  abortKind: AbortKind | undefined;
}

interface JobContext {
  readonly job: AssignJobMessage;
  readonly container: string;
  readonly running: RunningJob;
  readonly batcher: JobOutputBatcher;
  /** Stand der Repositories; wird während des Veröffentlichens fortgeschrieben. */
  readonly repositories: JobResultRepository[];
  /** Startpunkt je Repository (Commit nach dem Anlegen des Worktrees): Was danach dazukommt, hat der Job beigetragen. */
  readonly startCommits: Map<string, string>;
}

/** Wie oft ein abgewiesener Push nach dem Zusammenführen mit dem neueren Stand wiederholt wird. */
const PUSH_ATTEMPTS = 3;

interface Outcome {
  readonly status: HostJobFinalStatus;
  readonly error: string | undefined;
  readonly summary: string | undefined;
  /** Die CLI wurde vom Anbieter abgewiesen: Der Job wartet auf eine neue Anmeldung statt fehlzuschlagen. */
  readonly loginRequired?: LoginProvider;
  /** Die CLI hat ihr Nutzungslimit erreicht; der Server stellt den Job dann wieder in die Queue. */
  readonly usageLimit?: { readonly resetsAt: string | null };
  /** Verbrauch und Sitzung der CLI, damit der Server sie speichert (auch bei einem Fehlschlag). */
  readonly usage?: JobUsage;
  readonly sessionId?: string;
  readonly verify?: NonNullable<JobResultMessage["verify"]>;
}

/** Ergebnis des Laufs der CLI (Claude oder Codex) im Container. */
interface CliRun extends CliRunFacts {
  readonly usageLimit: boolean;
  readonly usageLimitResetsAt: Date | undefined;
  /** Sitzung der CLI in diesem Lauf, soweit sie sie nannte. */
  readonly sessionId: string | undefined;
  /** Verbrauch dieses Laufs. */
  readonly usage: UsageDelta | undefined;
}

export interface DockerJobExecutorOptions {
  readonly exec: ContainerExec;
  /** Git-Sidecar: Mirror aktualisieren, pushen und `gh` mit den Zugangsdaten des Hosts; nie im Container des Agents. */
  readonly git: GitSidecar;
  readonly config: JobExecutorConfig;
  readonly logger: Logger;
  /** Werkzeugkanal der Jobs zum Runner-MCP-Server (FR-MCP-01); pro Job geöffnet und nach dem Job geschlossen. */
  readonly agents: AgentChannel;
  /** Logins der CLIs: vor jedem Job frisch in den Runner, Abweisungen melden. Ohne sie bleibt es beim Stand des Containers. */
  readonly logins?: JobLogins;
  /** Name des Runner-Containers zu einer Runner-ID; Standard ist die Namenskonvention von `orca-host`. */
  readonly containerOf?: (runnerId: string) => string;
  /** Netzwerk-Allowlist: Adresse des Egress-Proxys je Runner (für den Browser) und die blockierten Hosts je Job (Hinweis am Jobende). */
  readonly egress?: EgressView;
}

const MAX_ERROR = 2000;
const LOGIN_LABELS: Readonly<Record<"claude" | "codex", string>> = { claude: "Claude", codex: "Codex" };
const MAX_SUMMARY = 8000;
const STDERR_TAIL_LINES = 5;

/**
 * Führt Jobs im Runner-Container aus (FR-JOB-05..09, FR-MERGE-01, FR-AUD-02): Worktrees anlegen, Claude headless starten,
 * die Ausgabe streamen, Änderungen committen, pushen, PR oder Vergleichslink erzeugen und die Worktrees aufräumen.
 * Jeder Befehl läuft als Argumentliste über `ContainerExec`; es gibt keinen Shell-String mit Benutzerdaten.
 */
export class DockerJobExecutor implements JobExecutor {
  private readonly running = new Map<string, RunningJob>();
  private readonly completed = new Map<string, JobResultMessage>();
  private readonly tasks = new Set<Promise<void>>();

  /** Serialisiert Git-Befehle auf dem gemeinsamen Repository (Fetch, Worktree anlegen/entfernen, Prune): sonst kollidieren parallele Jobs an `.git/*.lock`. */
  private readonly repoLocks = new KeyedMutex();

  constructor(private readonly options: DockerJobExecutorOptions) {}

  /** Wartet, bis alle laufenden Jobs abgeschlossen und gemeldet sind. */
  async drain(): Promise<void> {
    while (this.tasks.size > 0) {
      await Promise.all([...this.tasks]);
    }
  }

  assign(job: AssignJobMessage, send: JobSender): Promise<void> {
    // Nach einem Reconnect weist der Server noch nicht bestätigte Jobs erneut zu: Ergebnisse werden nochmals gesendet, nichts läuft doppelt.
    const done = this.completed.get(job.jobId);
    if (done !== undefined) {
      send(done);
      return Promise.resolve();
    }
    if (this.running.has(job.jobId)) {
      return Promise.resolve();
    }
    const invalid = validateJob(job);
    if (invalid !== undefined) {
      this.complete(job.jobId, send, { type: "jobResult", jobId: job.jobId, status: "failed", error: invalid, repositories: [] });
      return Promise.resolve();
    }
    const running: RunningJob = { controller: new AbortController(), maxTurns: job.limits.maxTurns, abortKind: undefined };
    this.running.set(job.jobId, running);
    this.options.logger.info(`Job #${String(job.jobNumber)} wird ausgeführt (Runner ${job.runnerId}).`);
    // Ein unerwarteter Fehler darf den Daemon nicht beenden: er wird protokolliert, der Job ist dann beendet.
    const task = this.execute(job, send, running).catch((error: unknown) => {
      this.options.logger.error(`Job #${String(job.jobNumber)} unerwartet abgebrochen: ${errorText(error)}`);
      this.running.delete(job.jobId);
    });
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
    const secrets = secretValues(job);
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
    const timer = setTimeout(() => {
      this.abort(job.jobId, "timeout");
    }, job.limits.timeoutMs);
    send({ type: "jobStatus", jobId: job.jobId, status: "running" });

    const networkMark = await this.options.egress?.mark(job.runnerId).catch(() => undefined);
    const outcome = await this.runSafely(ctx);
    clearTimeout(timer);
    await this.options.logins?.collect(ctx.container);
    await this.cleanup(ctx);
    await this.options.agents.close(job.jobId).catch((error: unknown) => {
      this.options.logger.warn(`Job #${String(job.jobNumber)}: Werkzeugkanal nicht vollständig geschlossen (${errorText(error)}).`);
    });
    if (networkMark !== undefined) {
      // Blockierte Hosts nennen, damit ein Mensch sie im Plugin «Netzwerk» freigeben kann (auch wenn der Job fehlschlug).
      const note = deniedHostsNote((await this.options.egress?.deniedSince(job.runnerId, networkMark).catch(() => [])) ?? []);
      if (note !== undefined) {
        batcher.add("status", note);
      }
    }
    batcher.add(outcome.status === "failed" ? "error" : "status", outcomeText(outcome));
    batcher.flush();

    this.running.delete(job.jobId);
    this.options.logger.info(`Job #${String(job.jobNumber)} beendet: ${outcome.status}.`);
    this.complete(job.jobId, send, {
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

  /** Führt den Job aus; Ausnahmen werden zu einem Ergebnis, ein Abbruch zu `cancelled` bzw. dem Zeitlimit. */
  private async runSafely(ctx: JobContext): Promise<Outcome> {
    try {
      return await this.run(ctx);
    } catch (error: unknown) {
      return stoppedOutcome(ctx.running) ?? { status: "failed", error: errorText(error), summary: undefined };
    }
  }

  private async run(ctx: JobContext): Promise<Outcome> {
    // Die CLI richtet sich nach der Capability des Agents; ohne passende CLI wird nichts im Container angelegt.
    const adapter = adapterFor(ctx.job.capability);
    if (adapter === undefined) {
      return failed(`Auf diesem Runner gibt es keine CLI für die Capability «${ctx.job.capability}».`);
    }
    const harness = harnessOf(ctx.job);
    const paths = await this.options.agents.open(ctx.job.jobId, ctx.job.runnerId, toolGroupsOf(ctx.job));
    await this.options.logins?.prepare(ctx.container);
    await this.prepare(ctx);
    const resumeSessionId = adapter.resumesSessions && harness.resumeSessionId !== undefined ? await this.restoreSession(ctx, harness.resumeSessionId) : undefined;
    const tally = new UsageTally();
    let cli = await this.runCli(ctx, adapter, paths, resumeSessionId === undefined ? {} : { resumeSessionId });
    tally.add(cli);
    const withFacts = (outcome: Outcome): Outcome => ({ ...outcome, ...tally.facts() });
    const broken = this.interpret(ctx, adapter, cli);
    if (broken !== undefined) {
      return withFacts(broken);
    }
    // Ein Agent mit Modus `read_only` committet und pusht nie (FR-JOB-05): Sein Worktree wird nur aufgeräumt.
    if (ctx.job.permissions.mode === "read_only") {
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
    const summary = withVerifyNote(summaryOf(cli), verify, harness.verify?.command);
    if (verify !== undefined && !verify.ok && harness.verify?.failIfRed === true) {
      return withFacts({ status: "failed", error: `Der Prüfbefehl «${harness.verify.command}» ist rot geblieben${verify.repairRounds > 0 ? ` (nach ${String(verify.repairRounds)} Reparaturrunde${verify.repairRounds === 1 ? "" : "n"})` : ""}.\n${verify.output}`, summary, verify });
    }
    await this.publish(ctx);
    const afterPublish = stoppedOutcome(ctx.running);
    if (afterPublish !== undefined) {
      return withFacts(afterPublish);
    }
    // Ein Fehler vor dem Push (Commit, Push) macht den Job fehlgeschlagen; ein fehlender PR nach erfolgreichem Push nicht.
    const brokenRepositories = ctx.repositories.filter((repository) => repository.error !== undefined && !repository.pushed);
    if (brokenRepositories.length > 0) {
      return withFacts(failed(`Veröffentlichen fehlgeschlagen für: ${brokenRepositories.map((repository) => repository.alias).join(", ")}.`));
    }
    return withFacts({ status: "succeeded", error: undefined, summary, ...(verify === undefined ? {} : { verify }) });
  }

  /**
   * Wertet den Lauf der CLI aus: Abbruch, Nutzungslimit, abgelaufener Login oder Fehler ergeben ein Ergebnis;
   * `undefined`, wenn der Lauf erfolgreich war.
   */
  private interpret(ctx: JobContext, adapter: CliAdapter, cli: CliRun): Outcome | undefined {
    const stopped = stoppedOutcome(ctx.running);
    if (stopped !== undefined) {
      return stopped;
    }
    // Nur ein Lauf, der nicht erfolgreich endete, zählt als Nutzungslimit: Claude meldet ein abgewiesenes Limit auch dann,
    // wenn es danach mit einem anderen Modell oder Zusatzvolumen weiterarbeitet.
    const unsuccessful = cli.exitCode !== 0 || cli.final?.isError !== false;
    if (cli.usageLimit && unsuccessful) {
      // Weiterhin `failed`, damit ältere Server den Job wie bisher behandeln; neue Server stellen ihn wieder in die Queue.
      return {
        status: "failed",
        error: "Nutzungslimit erreicht: Die CLI hat ihr Nutzungslimit erreicht. Der Job läuft weiter, sobald wieder Volumen verfügbar ist.",
        summary: undefined,
        usageLimit: { resetsAt: cli.usageLimitResetsAt?.toISOString() ?? null },
      };
    }
    if (cli.exitCode !== 0 || cli.final?.isError === true) {
      const loginFailure = detectLoginFailure(adapter.name, [cli.final?.text, cli.stderrTail]);
      if (loginFailure !== undefined) {
        this.options.logins?.reject(adapter.name, loginFailure);
        return {
          status: "failed",
          error: `${LOGIN_LABELS[adapter.name]} ist auf diesem Host nicht mehr angemeldet (${loginFailure}). Der Job wartet, bis sich der Besitzer des Hosts in hello-orca unter «Hosts» neu anmeldet.`,
          summary: undefined,
          loginRequired: adapter.name,
        };
      }
      return failed(adapter.failure(cli, ctx.job.limits.maxTurns));
    }
    return undefined;
  }

  /**
   * Plugin «Sitzung fortsetzen»: Die Sitzung des Vorgängers liegt im Runner unter `~/.claude/projects/<Arbeitsordner>/`.
   * Ein Folgeauftrag hat einen anderen Arbeitsordner; die Sitzungsdatei wird dorthin kopiert. Liefert die Sitzung, wenn
   * sie noch da ist, sonst `undefined` (der Job startet dann frisch).
   */
  private async restoreSession(ctx: JobContext, sessionId: string): Promise<string | undefined> {
    const result = await this.start(ctx.container, claudeSessionCopyArgv(sessionId, workingDirectory(ctx.job)), {}, ctx.running.controller.signal).catch(() => undefined);
    if (result?.exitCode === 0 && result.stdout.includes("ok")) {
      ctx.batcher.add("status", "Setzt die Sitzung des Vorgängers fort.");
      return sessionId;
    }
    ctx.batcher.add("status", "Die Sitzung des Vorgängers gibt es im Runner nicht mehr; der Job startet frisch.");
    return undefined;
  }

  /**
   * Plugin «Prüfbefehl»: Läuft in jedem Worktree mit Änderungen. Ist er rot, bekommt der Agent bis zu `maxRepairRounds`
   * Reparaturrunden (mit der Sitzung des vorigen Laufs, wenn die CLI das kann). Liefert den Stand und den letzten Lauf der CLI,
   * oder ein Ergebnis, wenn eine Reparaturrunde scheiterte oder der Job abgebrochen wurde.
   */
  private async verify(
    ctx: JobContext,
    adapter: CliAdapter,
    paths: AgentPaths,
    config: NonNullable<ReturnType<typeof harnessOf>["verify"]>,
    first: CliRun,
    tally: UsageTally,
  ): Promise<{ readonly cli: CliRun; readonly report: NonNullable<Outcome["verify"]>; readonly outcome?: Outcome }> {
    let cli = first;
    let rounds = 0;
    for (;;) {
      const failure = await this.runVerify(ctx, config);
      const stopped = stoppedOutcome(ctx.running);
      if (stopped !== undefined) {
        return { cli, report: { ok: false, repairRounds: rounds, output: failure ?? "" }, outcome: stopped };
      }
      if (failure === undefined) {
        ctx.batcher.add("status", rounds === 0 ? `Prüfbefehl «${config.command}» ist grün.` : `Prüfbefehl «${config.command}» ist nach ${String(rounds)} Reparaturrunde${rounds === 1 ? "" : "n"} grün.`);
        return { cli, report: { ok: true, repairRounds: rounds, output: "" } };
      }
      if (rounds >= config.maxRepairRounds) {
        ctx.batcher.add("error", `Prüfbefehl «${config.command}» ist rot.`);
        return { cli, report: { ok: false, repairRounds: rounds, output: failure.slice(-4000) } };
      }
      rounds += 1;
      ctx.batcher.add("status", `Prüfbefehl «${config.command}» ist rot. Reparaturrunde ${String(rounds)} von ${String(config.maxRepairRounds)}.`);
      const options: LaunchOptions =
        adapter.resumesSessions && cli.sessionId !== undefined
          ? { resumeSessionId: cli.sessionId, prompt: repairPrompt(config.command, failure, rounds, config.maxRepairRounds) }
          : { prompt: `${buildPrompt(ctx.job)}\n\n${repairPrompt(config.command, failure, rounds, config.maxRepairRounds)}` };
      cli = await this.runCli(ctx, adapter, paths, options);
      tally.add(cli);
      const broken = this.interpret(ctx, adapter, cli);
      if (broken !== undefined) {
        return { cli, report: { ok: false, repairRounds: rounds, output: failure.slice(-4000) }, outcome: broken };
      }
    }
  }

  /** Führt den Prüfbefehl in jedem Worktree mit Änderungen aus; die Ausgabe der roten Läufe oder `undefined`, wenn alle grün sind. */
  private async runVerify(ctx: JobContext, config: { readonly command: string; readonly timeoutSec: number }): Promise<string | undefined> {
    const failures: string[] = [];
    for (const repository of ctx.job.repositories) {
      const worktree = worktreePath(ctx.job.jobNumber, repository.alias);
      const changed = await this.hasChanges(ctx, repository.alias, worktree);
      if (!changed) {
        continue;
      }
      const result = await this.start(ctx.container, verifyArgv(config.command, config.timeoutSec), { cwd: worktree, env: projectEnv(ctx.job) }, ctx.running.controller.signal);
      if (result.exitCode !== 0) {
        const output = `${result.stdout}\n${result.stderr}`.trim();
        const timeout = result.exitCode === 124 ? `Zeitlimit von ${String(config.timeoutSec)} Sekunden überschritten.\n` : "";
        failures.push(`${ctx.job.repositories.length > 1 ? `[${repository.alias}] ` : ""}Code ${String(result.exitCode)}. ${timeout}${output.slice(-3000)}`);
      }
    }
    return failures.length === 0 ? undefined : failures.join("\n\n");
  }

  /** Hat der Job in diesem Repository etwas geändert (uncommittet oder eigene Commits)? */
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
   * Worktrees anlegen: je Repository `git fetch origin` und `git worktree add -B orca/job-<n> … origin/<start>`. Start ist
   * der Branch des Jobs, wenn es ihn auf `origin` schon gibt (Plan, Folgeauftrag, Konfliktjob: der Job setzt den
   * bestehenden Pull Request fort), sonst der Standard-Branch. Danach werden Branches der Vorgänger zusammengeführt.
   */
  private async prepare(ctx: JobContext): Promise<void> {
    const { job } = ctx;
    // Reste eines früheren, abgebrochenen Laufs entfernen, sonst scheitert `-B` an einem belegten Branch.
    await this.mustRun(ctx, removeTreeArgv(jobWorkDir(job.jobNumber)), "Aufräumen");
    for (const repository of job.repositories) {
      await this.withRepoLock(ctx, repository.alias, () => this.mustRun(ctx, pruneArgv(repoPath(repository.alias)), `Git-Status von «${repository.alias}»`));
    }
    await this.mustRun(ctx, mkdirArgv(jobWorkDir(job.jobNumber)), "Arbeitsordner");
    for (const repository of job.repositories) {
      const repo = repoPath(repository.alias);
      const worktree = worktreePath(job.jobNumber, repository.alias);
      const existing = await this.withRepoLock(ctx, repository.alias, async () => {
        await this.syncMirror(ctx, repository);
        await this.mustRun(ctx, fetchArgv(repo), `Fetch von «${repository.alias}»`);
        const published = await this.remoteBranchExists(ctx, repo, job.branch);
        if (job.existingBranch === true && !published) {
          throw new Error(`Der Branch «${job.branch}» fehlt im Repository «${repository.alias}».`);
        }
        const startPoint = published ? job.branch : repository.defaultBranch;
        await this.mustRun(ctx, worktreeAddArgv(repo, localBranchOf(job), worktree, startPoint), `Worktree für «${repository.alias}»`);
        // Welche Branches der Vorgänger gibt es in diesem Repository? (Nach dem Fetch prüfen; fehlende werden übersprungen.)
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
          throw new Error(`Der Branch «${base}» des Vorgänger-Jobs lässt sich im Repository «${repository.alias}» nicht ohne Konflikt in «${job.branch}» zusammenführen${detail(merge)}`);
        }
      }
      const head = CommitHash.safeParse((await this.mustRun(ctx, headArgv(worktree), `Startpunkt von «${repository.alias}»`)).stdout);
      if (!head.success) {
        throw new Error(`Der Startpunkt von «${repository.alias}» ist kein gültiger Commit.`);
      }
      ctx.startCommits.set(repository.alias, head.data);
    }
  }

  private async remoteBranchExists(ctx: JobContext, repo: string, branch: string): Promise<boolean> {
    const check = await this.start(ctx.container, remoteBranchExistsArgv(repo, branch), {}, ctx.running.controller.signal);
    return check.exitCode === 0;
  }

  /**
   * Aktualisiert den Mirror des Repositories im Git-Sidecar (mit den Zugangsdaten des Hosts). Der Agent holt danach per
   * `git fetch origin` aus dem Mirror; er selbst kommt nie ans Netzwerk-Login.
   */
  private async syncMirror(ctx: JobContext, repository: RepositorySpec): Promise<void> {
    await this.mustGit(ctx, mirrorSyncArgv(repository.alias, repository.url, repository.defaultBranch), `Mirror-Update von «${repository.alias}»`);
  }

  /** Führt `task` aus, solange kein anderer Job im selben Container am selben Repository Git-Befehle ausführt. */
  private withRepoLock<T>(ctx: JobContext, alias: string, task: () => Promise<T>): Promise<T> {
    return this.repoLocks.run(`${ctx.container}\0${repoPath(alias)}`, task);
  }

  /** Startet die CLI headless und streamt ihre Ausgabe; bei Abbruch, Zeit- oder Rundenlimit wird der Prozess im Container beendet. */
  private async runCli(ctx: JobContext, adapter: CliAdapter, paths: AgentPaths, launchOptions: LaunchOptions = {}): Promise<CliRun> {
    const { job, container, batcher, running } = ctx;
    const pidFile = pidFilePath(job.jobNumber);
    const proxyUrl = this.options.egress?.proxyUrlOf(job.runnerId);
    const launch = adapter.launch(job, paths, proxyUrl === undefined ? launchOptions : { ...launchOptions, proxyUrl });
    const parser = adapter.createParser();
    const splitter = new LineSplitter();
    const stderrSplitter = new LineSplitter();
    const stderr: string[] = [];
    const seen: { final: FinalResult | undefined; usageLimit: boolean; usageLimitResetsAt: Date | undefined; turns: number; sessionId: string | undefined; usage: UsageDelta | undefined } = {
      final: undefined,
      usageLimit: false,
      usageLimitResetsAt: undefined,
      turns: 0,
      sessionId: undefined,
      usage: undefined,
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
          ...(before?.costUsd === undefined && parsed.usage.costUsd === undefined ? {} : { costUsd: (before?.costUsd ?? 0) + (parsed.usage.costUsd ?? 0) }),
        };
      }
      seen.usageLimit ||= parsed.usageLimit;
      seen.usageLimitResetsAt = parsed.usageLimitResetsAt ?? seen.usageLimitResetsAt;
      if (parsed.turnStarted === true) {
        seen.turns += 1;
        // Die CLI setzt das Rundenlimit nicht selbst durch (Codex): hello-orca bricht ab, sobald es überschritten wird.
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
    };
  }

  /** SIGTERM an den Prozess im Container, nach `killGraceMs` SIGKILL; der Client-Prozess wird dabei ebenfalls beendet. */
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
   * Commit, Push und PR bzw. Vergleichslink je Repository mit eigenen Commits (FR-MERGE-01). Ein Job ohne eigene Commits
   * (z. B. eine reine Prüfung) pusht nichts und öffnet keinen PR. Fehler betreffen nur dieses Repository.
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
        const status = await this.mustRun(ctx, statusArgv(worktree), `Status von «${repository.alias}»`);
        if (status.stdout.trim() !== "") {
          await this.mustRun(ctx, addAllArgv(worktree), `git add («${repository.alias}»)`);
          await this.mustRun(ctx, commitArgv(worktree, commitSubject(job), job.commitTrailer), `Commit («${repository.alias}»)`);
        }
        const start = ctx.startCommits.get(repository.alias);
        if (start === undefined) {
          throw new Error(`Der Startpunkt von «${repository.alias}» ist unbekannt.`);
        }
        const counted = CountOutput.safeParse((await this.mustRun(ctx, ownCommitCountArgv(worktree, start), "Zählen der Commits")).stdout);
        if (!counted.success) {
          throw new Error(`Die Commit-Zahl von «${repository.alias}» ist ungültig.`);
        }
        commitCount = counted.data;
        if (commitCount === 0) {
          repositories[index] = toEntry(repository.alias, job.branch, false, 0, undefined, undefined, undefined);
          continue;
        }
        const pushError = await this.pushWithRetry(ctx, repository, worktree);
        if (pushError !== undefined) {
          repositories[index] = toEntry(repository.alias, job.branch, false, commitCount, undefined, undefined, pushError);
          continue;
        }
        pushed = true;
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

  /**
   * Pusht `HEAD` als Branch des Jobs. Hat ein paralleler Job desselben Plans inzwischen auf denselben Branch gepusht, wird
   * dessen Stand zusammengeführt und erneut gepusht. Liefert die Fehlermeldung oder `undefined` bei Erfolg.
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
        return `Push fehlgeschlagen${detail(push)}`;
      }
      await this.withRepoLock(ctx, alias, async () => {
        await this.syncMirror(ctx, repository);
        await this.mustRun(ctx, fetchBranchArgv(repoPath(alias), job.branch), `Fetch von «${job.branch}»`);
      });
      const merge = await this.start(ctx.container, mergeBaseBranchArgv(worktree, job.branch), {}, ctx.running.controller.signal);
      if (merge.exitCode !== 0) {
        await this.start(ctx.container, mergeAbortArgv(worktree), {}, undefined).catch(() => undefined);
        return `Push fehlgeschlagen: «${job.branch}» hat inzwischen Änderungen eines anderen Jobs, die sich nicht ohne Konflikt zusammenführen lassen${detail(merge)}`;
      }
    }
  }

  private async ghReady(ctx: JobContext): Promise<boolean> {
    const result = await this.startGit(ctx, ghAuthArgv()).catch(() => undefined);
    return result?.exitCode === 0;
  }

  /**
   * Der PR zum Branch des Jobs: Gibt es schon einen offenen (früherer Job desselben Plans, Folgeauftrag, Konfliktjob),
   * aktualisiert der Push ihn, und hier wird nur seine Adresse gelesen. Sonst wird er erstellt.
   */
  private async pullRequestFor(ctx: JobContext, repository: RepositorySpec): Promise<{ url: string | undefined; error: string | undefined }> {
    const { job } = ctx;
    const repo = ghRepoOf(repository.url);
    if (repo === undefined) {
      return { url: undefined, error: "Pull Request konnte nicht erstellt werden: Die Repository-URL hat nicht die Form Besitzer/Repository." };
    }
    const listed = await this.startGit(ctx, openPrOfBranchArgv(repo, job.branch));
    const open = listed.exitCode === 0 ? parseGhJson(GhOpenPrList, listed.stdout) : undefined;
    const existing = open?.[0];
    if (existing !== undefined) {
      return { url: existing.url, error: undefined };
    }
    const body = `Orca-Job #${String(job.jobNumber)}\n\nAuftrag:\n${job.prompt.instruction}`;
    const result = await this.startGit(ctx, prCreateArgv(repo, job.branch, repository.defaultBranch, commitSubject(job), body));
    if (result.exitCode !== 0) {
      return { url: undefined, error: `Pull Request konnte nicht erstellt werden${detail(result)}` };
    }
    const url = parsePullRequestUrl(result.stdout);
    return url === undefined ? { url: undefined, error: "gh hat keine Pull-Request-Adresse ausgegeben." } : { url, error: undefined };
  }

  /** Räumt die Worktrees auf; der Branch bleibt (FR-JOB-05). Läuft auch nach Abbruch, daher ohne Abbruchsignal. */
  private async cleanup(ctx: JobContext): Promise<void> {
    const { job, container } = ctx;
    const runLogged = async (argv: readonly string[]): Promise<void> => {
      const result = await this.start(container, argv, {}, undefined).catch((error: unknown) => errorText(error));
      if (typeof result === "string" || result.exitCode !== 0) {
        this.options.logger.warn(`Job #${String(job.jobNumber)}: Aufräumen unvollständig (${argv.slice(0, 4).join(" ")}).`);
      }
    };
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
      throw new Error(`${label} fehlgeschlagen${detail(result)}`);
    }
    return result;
  }

  /** Wie `mustRun`, aber im Git-Sidecar (`orca-git`) statt im Container des Agents. */
  private async mustGit(ctx: JobContext, argv: readonly string[], label: string): Promise<ExecResult> {
    const result = await this.startGit(ctx, argv);
    if (result.exitCode !== 0) {
      throw new Error(`${label} fehlgeschlagen${detail(result)}`);
    }
    return result;
  }

  /** Startet `orca-git` in einem kurzlebigen Sidecar mit den Volumes des Runners; Abbruch des Jobs beendet den Sidecar. */
  private startGit(ctx: JobContext, argv: readonly string[]): Promise<ExecResult> {
    return this.attach(this.options.git.start(argv[0] === "gh" ? undefined : ctx.job.runnerId, argv), ctx.running.controller.signal);
  }

  /** Startet einen Befehl; bei Abbruchsignal wird der lokale Client beendet (der Aufrufer beendet den Prozess im Container). */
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

  private complete(jobId: string, send: JobSender, result: JobResultMessage): void {
    // Wartet der Job auf eine Anmeldung, weist der Server ihn danach erneut zu: Dann soll er wirklich neu laufen.
    if (result.loginRequired !== undefined) {
      send(result);
      return;
    }
    this.completed.set(jobId, result);
    if (this.completed.size > this.options.config.completedMemory) {
      const oldest = this.completed.keys().next();
      if (oldest.done !== true) {
        this.completed.delete(oldest.value);
      }
    }
    send(result);
  }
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

/** Abschlussbericht der CLI, wenn der Lauf erfolgreich war. */
function summaryOf(cli: CliRun): string | undefined {
  return cli.final?.isError === false ? cli.final.text : undefined;
}

/** Hängt das Ergebnis des Prüfbefehls an den Bericht, damit es im Thread steht. */
function withVerifyNote(summary: string | undefined, verify: Outcome["verify"], command: string | undefined): string | undefined {
  if (verify === undefined || command === undefined) {
    return summary;
  }
  const rounds = verify.repairRounds === 0 ? "" : ` nach ${String(verify.repairRounds)} Reparaturrunde${verify.repairRounds === 1 ? "" : "n"}`;
  const note = verify.ok ? `✓ Prüfbefehl «${command}» ist grün${rounds}.` : `⚠ Prüfbefehl «${command}» ist rot geblieben${rounds}. Bitte vor dem Merge prüfen.\n\n\`\`\`\n${verify.output.slice(-1500)}\n\`\`\``;
  return summary === undefined || summary.trim() === "" ? note : `${summary}\n\n${note}`;
}

function failed(error: string): Outcome {
  return { status: "failed", error, summary: undefined };
}

function stoppedOutcome(running: RunningJob): Outcome | undefined {
  switch (running.abortKind) {
    case undefined:
      return undefined;
    case "cancel":
      return { status: "cancelled", error: undefined, summary: undefined };
    case "timeout":
      return failed("Das Zeitlimit des Jobs wurde überschritten.");
    case "turns":
      return failed(`Das Rundenlimit von ${String(running.maxTurns)} Runden wurde erreicht.`);
  }
}

function outcomeText(outcome: Outcome): string {
  switch (outcome.status) {
    case "succeeded":
      return "Job erfolgreich abgeschlossen.";
    case "cancelled":
      return "Job abgebrochen.";
    case "failed":
      return outcome.error ?? "Job fehlgeschlagen.";
  }
}

/** Kurzer Hinweis aus der Ausgabe eines fehlgeschlagenen Befehls. */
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
