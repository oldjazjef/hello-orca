import { ChangeDetectionStrategy, Component, computed, inject } from "@angular/core";
import type { Job } from "@orca/protocol";
import { ChatStore } from "../chat/chat-store";
import { jobDuration, jobStartedLabel, jobStatusDisplay, jobTitle } from "../chat/job-labels";
import { t } from "../i18n/i18n";
import { Clock } from "../ui/clock";
import { EmptyState } from "../ui/empty-state";
import { Pill } from "../ui/pill";

/** All jobs of the project as a table, newest first. A click opens the task in the side panel. */
@Component({
  selector: "orca-jobs-list",
  imports: [Pill, EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (rows().length === 0) {
      <orca-empty-state
        [heading]="t('project.jobsList.emptyHeading')"
        [description]="t('project.jobsList.emptyDescription')"
        data-testid="jobs-empty"
      />
    } @else {
      <div class="table-wrap">
        <table data-testid="jobs-table">
          <caption class="sr-only">{{ t("project.jobsList.caption") }}</caption>
          <thead>
            <tr>
              <th scope="col">{{ t("project.jobsList.status") }}</th>
              <th scope="col">{{ t("project.jobsList.number") }}</th>
              <th scope="col">{{ t("project.jobsList.task") }}</th>
              <th scope="col">{{ t("project.jobsList.agent") }}</th>
              <th scope="col">{{ t("project.jobsList.started") }}</th>
              <th scope="col">{{ t("project.jobsList.duration") }}</th>
            </tr>
          </thead>
          <tbody>
            @for (job of rows(); track job.id) {
              <tr [class.selected]="job.threadRootMessageId === store.openThreadId()" data-testid="job-row">
                <td><orca-pill [variant]="variant(job)">{{ statusLabel(job) }}</orca-pill></td>
                <td class="num">#{{ job.number }}@if (job.attempt > 1) {<span class="attempt"> · {{ t("project.jobsList.attempt", { attempt: job.attempt }) }}</span>}</td>
                <td>
                  <button type="button" class="link" (click)="store.openThread(job.threadRootMessageId)" [attr.aria-label]="t('project.jobsList.open', { number: job.number })" data-testid="job-row-open">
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
  protected readonly t = t;
  protected readonly store = inject(ChatStore);
  private readonly clock = inject(Clock);

  protected readonly rows = computed(() => [...this.store.jobs()].sort((a, b) => b.number - a.number));

  protected variant(job: Job) {
    return jobStatusDisplay(job).variant;
  }

  protected statusLabel(job: Job): string {
    return jobStatusDisplay(job).label;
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
