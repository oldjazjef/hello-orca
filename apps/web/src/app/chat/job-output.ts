import { DestroyRef, inject, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { JobOutputEntry, ProjectEvent } from "@orca/protocol";
import { filter, type Subscription } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";

/** Blocks per page when loading more (FR-JOB-06). */
const PAGE_SIZE = 200;

/**
 * Merges output blocks without duplicates (FR-SRV-09): a `seq` is included once, the block seen first
 * wins. The result is sorted ascending by `seq`.
 */
export function mergeOutputEntries(current: readonly JobOutputEntry[], incoming: readonly JobOutputEntry[]): JobOutputEntry[] {
  const bySeq = new Map<number, JobOutputEntry>();
  for (const entry of [...current, ...incoming]) {
    if (!bySeq.has(entry.seq)) {
      bySeq.set(entry.seq, entry);
    }
  }
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** The highest `seq` already known (0 while there is nothing); cursor for loading more. */
export function lastOutputSeq(entries: readonly JobOutputEntry[]): number {
  return entries.reduce((highest, entry) => Math.max(highest, entry.seq), 0);
}

/**
 * Live output of a job: loads the blocks page by page over REST and, on every `jobOutput` event with a
 * higher `seq`, appends the missing blocks (FR-JOB-06). Several events during a load are combined into one
 * reload; blocks with a known `seq` are discarded.
 */
@Injectable()
export class JobOutputStore {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);

  readonly entries = signal<readonly JobOutputEntry[]>([]);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  private scope: { readonly workspaceId: string; readonly projectId: string; readonly jobId: string } | undefined;
  private subscription: Subscription | undefined;
  /** Counter so that responses for a superseded job are ignored. */
  private generation = 0;
  private busy = false;
  private again = false;
  /** Highest `seq` an event has reported; reloading is only needed while the output lags behind it. */
  private latestEventSeq = 0;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.subscription?.unsubscribe();
    });
  }

  /** Starts the output of a job afresh (also for a different job). */
  start(workspaceId: string, projectId: string, jobId: string): void {
    this.subscription?.unsubscribe();
    this.generation += 1;
    this.scope = { workspaceId, projectId, jobId };
    this.entries.set([]);
    this.error.set(null);
    this.busy = false;
    this.again = false;
    this.latestEventSeq = 0;
    this.subscription = this.stream.events
      .pipe(
        filter((event): event is Extract<ProjectEvent, { type: "jobOutput" }> => event.type === "jobOutput" && event.jobId === jobId),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((event) => {
        this.latestEventSeq = Math.max(this.latestEventSeq, event.seq);
        if (event.seq > lastOutputSeq(this.entries())) {
          this.sync();
        }
      });
    this.sync();
  }

  private sync(): void {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    this.fetchFrom(lastOutputSeq(this.entries()), this.generation);
  }

  private fetchFrom(afterSeq: number, generation: number): void {
    const scope = this.scope;
    if (scope === undefined) {
      this.busy = false;
      return;
    }
    this.loading.set(true);
    this.api
      .jobOutput(scope.workspaceId, scope.projectId, scope.jobId, { afterSeq, limit: PAGE_SIZE })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (page) => {
          if (generation !== this.generation) {
            return;
          }
          this.entries.update((current) => mergeOutputEntries(current, page.entries));
          if (page.nextAfterSeq !== null) {
            this.fetchFrom(page.nextAfterSeq, generation);
            return;
          }
          this.finish();
        },
        error: (error: unknown) => {
          if (generation !== this.generation) {
            return;
          }
          this.error.set(apiErrorMessage(error, t("chat.output.loadFailed")));
          this.finish();
        },
      });
  }

  private finish(): void {
    this.loading.set(false);
    this.busy = false;
    if (this.again) {
      this.again = false;
      if (lastOutputSeq(this.entries()) < this.latestEventSeq) {
        this.sync();
      }
    }
  }
}

/** A tool call from the text of a `tool` block: name first, arguments after it (e.g. "Read src/a.ts"). */
export function splitToolText(text: string): { readonly name: string; readonly args: string } {
  const separator = text.indexOf(" ");
  return separator < 0 ? { name: text, args: "" } : { name: text.slice(0, separator), args: text.slice(separator + 1) };
}
