import { DestroyRef, inject, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { JobOutputEntry, ProjectEvent } from "@orca/protocol";
import { filter, type Subscription } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { ProjectStream } from "../realtime/project-stream";

/** Blöcke je Seite beim Nachladen (FR-JOB-06). */
const PAGE_SIZE = 200;

/**
 * Führt Ausgabeblöcke zusammen, ohne Doppelte (FR-SRV-09): Ein `seq` ist einmal enthalten, der zuerst gesehene
 * Block gilt. Das Ergebnis ist aufsteigend nach `seq` sortiert.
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

/** Der höchste bereits bekannte `seq` (0, solange nichts da ist); Cursor für das Nachladen. */
export function lastOutputSeq(entries: readonly JobOutputEntry[]): number {
  return entries.reduce((highest, entry) => Math.max(highest, entry.seq), 0);
}

/**
 * Live-Ausgabe eines Jobs: lädt die Blöcke seitenweise über REST und hängt bei jedem `jobOutput`-Ereignis mit
 * höherem `seq` die fehlenden Blöcke an (FR-JOB-06). Mehrere Ereignisse während eines Ladevorgangs werden zu einem
 * Nachladen zusammengefasst; Blöcke mit bekannter `seq` werden verworfen.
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
  /** Zähler, damit Antworten eines abgelösten Jobs ignoriert werden. */
  private generation = 0;
  private busy = false;
  private again = false;
  /** Höchster `seq`, den ein Ereignis gemeldet hat; ein Nachladen ist nur nötig, solange die Ausgabe dahinter liegt. */
  private latestEventSeq = 0;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.subscription?.unsubscribe();
    });
  }

  /** Beginnt die Ausgabe eines Jobs neu (auch bei einem anderen Job). */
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
          this.error.set(apiErrorMessage(error, "Die Ausgabe konnte nicht geladen werden."));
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

/** Ein Werkzeugaufruf aus dem Text eines `tool`-Blocks: Name vorn, Argumente dahinter (z. B. „Read src/a.ts“). */
export function splitToolText(text: string): { readonly name: string; readonly args: string } {
  const separator = text.indexOf(" ");
  return separator < 0 ? { name: text, args: "" } : { name: text.slice(0, separator), args: text.slice(separator + 1) };
}
