import { ChangeDetectionStrategy, Component, computed, inject } from "@angular/core";
import type { Job } from "@orca/protocol";
import { ChatStore } from "../chat/chat-store";
import { JOB_STATUS_LABELS, jobDuration, jobStartedLabel, jobStatusVariant, jobTitle } from "../chat/job-labels";
import { Clock } from "../ui/clock";
import { EmptyState } from "../ui/empty-state";
import { Pill } from "../ui/pill";

/** Alle Jobs des Projekts als Tabelle, neueste zuerst. Ein Klick öffnet den Auftrag im Seitenbereich. */
@Component({
  selector: "orca-jobs-list",
  imports: [Pill, EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (rows().length === 0) {
      <orca-empty-state
        heading="Noch keine Aufträge"
        description="Ein Auftrag entsteht mit jeder Nachricht im Chat: mit @ an einen Agenten oder ein Team, ohne @ an den Koordinator."
        data-testid="jobs-empty"
      />
    } @else {
      <div class="table-wrap">
        <table data-testid="jobs-table">
          <caption class="sr-only">Aufträge des Projekts</caption>
          <thead>
            <tr>
              <th scope="col">Status</th>
              <th scope="col">Nr.</th>
              <th scope="col">Auftrag</th>
              <th scope="col">Agent</th>
              <th scope="col">Gestartet</th>
              <th scope="col">Dauer</th>
            </tr>
          </thead>
          <tbody>
            @for (job of rows(); track job.id) {
              <tr [class.selected]="job.threadRootMessageId === store.openThreadId()" data-testid="job-row">
                <td><orca-pill [variant]="variant(job)">{{ statusLabel(job) }}</orca-pill></td>
                <td class="num">#{{ job.number }}@if (job.attempt > 1) {<span class="attempt"> · V{{ job.attempt }}</span>}</td>
                <td>
                  <button type="button" class="link" (click)="store.openThread(job.threadRootMessageId)" [attr.aria-label]="'Auftrag #' + job.number + ' öffnen'" data-testid="job-row-open">
                    {{ title(job) }}
                  </button>
                </td>
                <td>&#64;{{ job.agentHandle }}</td>
                <td>{{ started(job) }}</td>
                <td>{{ duration(job) ?? "–" }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .num {
      color: var(--muted-foreground);
      white-space: nowrap;
    }
    tr.selected td {
      background: var(--accent);
    }
    .link {
      padding: 0;
      border: 0;
      background: none;
      color: var(--foreground);
      font: inherit;
      font-weight: 600;
      text-align: start;
      cursor: pointer;
    }
    .link:hover {
      color: var(--primary);
      text-decoration: underline;
    }
  `,
})
export class JobsList {
  protected readonly store = inject(ChatStore);
  private readonly clock = inject(Clock);

  protected readonly rows = computed(() => [...this.store.jobs()].sort((a, b) => b.number - a.number));

  protected variant(job: Job) {
    return jobStatusVariant(job.status);
  }

  protected statusLabel(job: Job): string {
    return JOB_STATUS_LABELS[job.status];
  }

  protected title(job: Job): string {
    return jobTitle(job);
  }

  protected started(job: Job): string {
    return jobStartedLabel(job, this.clock.now());
  }

  protected duration(job: Job): string | undefined {
    return jobDuration(job, this.clock.now());
  }
}
