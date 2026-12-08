import type {
  ChangeSetRepositoryReport,
  MergeChangeSetMessage,
  MergeOutcomeStatus,
  MergeRepositorySpec,
  MergeResultMessage,
  PrStatusMessage,
  RefreshChangeSetMessage,
} from "@orca/protocol";
import { type ContainerExec, type ExecOptions, type ExecResult } from "./container-exec.js";
import { errorText } from "./errors.js";
import { type JobSender } from "./job-executor.js";
import { type PrCheck, classifyPr, GhMergedPrView, GhPrView, parseGhJson, prMergeArgv, prMergedViewArgv, prViewArgv } from "./change-set-plan.js";
import { containerName, type Logger } from "./runner-manager.js";
import { PROJECT_ROOT } from "./job-plan.js";

const MAX_ERROR = 2000;

export interface ChangeSetExecutorOptions {
  readonly exec: ContainerExec;
  readonly logger: Logger;
  /** Name des Runner-Containers zu einer Runner-ID; Standard ist die Namenskonvention von `orca-host`. */
  readonly containerOf?: (runnerId: string) => string;
}

/** Ergebnis der Abfrage eines PRs: die Einstufung oder der Fehler von `gh`. */
interface PrView {
  readonly spec: MergeRepositorySpec;
  readonly check: PrCheck | undefined;
  readonly error: string | undefined;
}

/**
 * Führt die Befehle eines Change Sets im Runner-Container aus (FR-MERGE-03/04, FR-CHAT-06): `gh pr view` für den Stand,
 * `gh pr merge` für den Merge. Der Merge läuft mit den Zugangsdaten des Runner-Besitzers, die im Container gemountet
 * sind (FR-REPO-03). hello-orca prüft zuerst alle PRs; nur wenn alle mergebar sind, wird gemergt, und zwar in Reihenfolge.
 * GitHub kann Merges über mehrere Repositories nicht atomar ausführen: Schlägt ein Merge später fehl, meldet der Host
 * `partially_merged` mit dem Stand je Repository.
 */
export class ChangeSetExecutor {
  constructor(private readonly options: ChangeSetExecutorOptions) {}

  /** Stand aller PRs eines Change Sets (`prStatus`); ein Fehler betrifft nur das jeweilige Repository. */
  async refresh(message: RefreshChangeSetMessage, send: JobSender): Promise<void> {
    const container = this.containerOf(message.runnerId);
    const views = await this.viewAll(container, message.repositories);
    const report: PrStatusMessage = {
      type: "prStatus",
      jobId: message.jobId,
      changeSetId: message.changeSetId,
      repositories: views.map(reportOf),
    };
    send(report);
  }

  /**
   * Mergt das Change Set in der angegebenen Reihenfolge (`mergeResult`). Vorab werden alle PRs geprüft; ist einer nicht
   * mergebar, wird nichts gemergt. Schlägt ein Merge danach fehl, endet der Lauf dort.
   */
  async merge(message: MergeChangeSetMessage, send: JobSender): Promise<void> {
    const container = this.containerOf(message.runnerId);
    const ordered = [...message.repositories].sort((a, b) => a.mergeOrder - b.mergeOrder);
    const views = await this.viewAll(container, ordered);

    const conflicts = views.filter((view) => view.check?.conflict === true);
    if (conflicts.length > 0) {
      send(
        resultOf(message, "conflict", `Merge-Konflikt in: ${names(conflicts)}. Es wurde nichts gemergt.`, views.map(reportOf)),
      );
      return;
    }
    const blocked = views.filter((view) => view.check?.blocker !== undefined || view.error !== undefined);
    if (blocked.length > 0) {
      const reasons = blocked.map((view) => `«${view.spec.alias}» ${view.check?.blocker ?? view.error ?? "ist nicht mergebar"}`);
      send(resultOf(message, "failed", `Nicht mergebar: ${reasons.join("; ")}. Es wurde nichts gemergt.`, views.map(reportOf)));
      return;
    }

    const reports = views.map(reportOf);
    let merged = 0;
    let failure: string | undefined;
    for (const [index, spec] of ordered.entries()) {
      const result = await this.run(container, prMergeArgv(spec.prNumber, message.method), spec.alias).catch((error: unknown) => errorText(error));
      if (typeof result === "string" || result.exitCode !== 0) {
        failure = `Merge von «${spec.alias}» fehlgeschlagen${typeof result === "string" ? `: ${result}` : detail(result)}`;
        break;
      }
      merged += 1;
      const sha = await this.mergeCommitOf(container, spec);
      reports[index] = {
        alias: spec.alias,
        prState: "merged",
        mergeable: null,
        ...(sha === undefined ? {} : { mergeCommitSha: sha }),
      };
    }
    const status: MergeOutcomeStatus = failure === undefined ? "merged" : merged === 0 ? "failed" : "partially_merged";
    send(resultOf(message, status, failure === undefined ? undefined : clip(failure), reports));
    this.options.logger.info(`Change Set ${message.changeSetId}: ${status} (${String(merged)} von ${String(ordered.length)} gemergt).`);
  }

  /** Alle PRs in Reihenfolge abfragen; ein Fehler bei einem PR stoppt die Abfrage der übrigen nicht. */
  private async viewAll(container: string, repositories: readonly MergeRepositorySpec[]): Promise<PrView[]> {
    const views: PrView[] = [];
    for (const spec of repositories) {
      views.push(await this.viewOf(container, spec));
    }
    return views;
  }

  private async viewOf(container: string, spec: MergeRepositorySpec): Promise<PrView> {
    try {
      const result = await this.run(container, prViewArgv(spec.prNumber), spec.alias);
      if (result.exitCode !== 0) {
        return { spec, check: undefined, error: clip(`gh pr view fehlgeschlagen${detail(result)}`) };
      }
      const view = parseGhJson(GhPrView, result.stdout);
      if (view === undefined) {
        return { spec, check: undefined, error: "gh hat eine unerwartete Antwort geliefert." };
      }
      return { spec, check: classifyPr(view), error: undefined };
    } catch (error: unknown) {
      return { spec, check: undefined, error: clip(errorText(error)) };
    }
  }

  /** Der Merge-Commit eines gemergten PRs; `undefined`, wenn GitHub ihn nicht oder in unerwarteter Form liefert. */
  private async mergeCommitOf(container: string, spec: MergeRepositorySpec): Promise<string | undefined> {
    try {
      const result = await this.run(container, prMergedViewArgv(spec.prNumber), spec.alias);
      const view = result.exitCode === 0 ? parseGhJson(GhMergedPrView, result.stdout) : undefined;
      if (view === undefined) {
        this.options.logger.warn(`Merge-Commit von «${spec.alias}» nicht ermittelt.`);
        return undefined;
      }
      return view.mergeCommit?.oid;
    } catch (error: unknown) {
      this.options.logger.warn(`Merge-Commit von «${spec.alias}» nicht ermittelt (${errorText(error)}).`);
      return undefined;
    }
  }

  /** Startet einen `gh`-Befehl im Repository des Aliasses im Container, als Argumentliste ohne Shell. */
  private run(container: string, argv: readonly string[], alias: string): Promise<ExecResult> {
    const options: ExecOptions = { cwd: `${PROJECT_ROOT}/${alias}` };
    return this.options.exec.start(container, argv, options).finished;
  }

  private containerOf(runnerId: string): string {
    return (this.options.containerOf ?? containerName)(runnerId);
  }
}

/** Stand eines Repositories als Bericht; Fehler und Konflikt werden ausgewiesen. */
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
  return views.map((view) => `«${view.spec.alias}»`).join(", ");
}

/** Kurzer Hinweis aus der Ausgabe eines fehlgeschlagenen Befehls. */
function detail(result: ExecResult): string {
  const text = result.stderr.trim() || result.stdout.trim();
  return text === "" ? ` (Code ${String(result.exitCode)})` : `: ${clip(text, 500)}`;
}

function clip(text: string, max = MAX_ERROR): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
