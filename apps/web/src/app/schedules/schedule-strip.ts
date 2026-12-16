import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from "@angular/core";
import { RouterLink } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideCalendarClock } from "@ng-icons/lucide";
import type { JobStatus, Schedule } from "@orca/protocol";
import { ChatStore } from "../chat/chat-store";
import { jobStatusDisplay } from "../chat/job-labels";
import { t } from "../i18n/i18n";
import { Clock } from "../ui/clock";
import { ProjectSchedules } from "./project-schedules";
import { describeSchedule, untilText } from "./schedule-text";

/**
 * Upcoming recurring jobs above the jobs flow: one chip per switched-on schedule with its rhythm, the next run and
 * the state of the last run. A click on the last run opens its thread; "Manage" leads to Settings → Schedules.
 */
@Component({
  selector: "orca-schedule-strip",
  imports: [RouterLink, NgIcon],
  providers: [ProjectSchedules, provideIcons({ lucideCalendarClock })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (visible().length > 0 || paused() > 0) {
      <section class="strip" [attr.aria-label]="t('schedules.strip.label')" data-testid="schedule-strip">
        <header class="strip-head">
          <ng-icon name="lucideCalendarClock" size="16" aria-hidden="true" />
          <h3>{{ t("schedules.strip.heading") }}</h3>
          @if (paused() > 0) {
            <span class="paused">{{ t("schedules.strip.paused", { count: paused() }) }}</span>
          }
          <a class="manage" routerLink="." [queryParams]="{ tab: 'settings', section: 'schedules' }" queryParamsHandling="merge" data-testid="schedule-strip-manage">{{ t("schedules.strip.manage") }}</a>
        </header>
        <ul class="chips">
          @for (schedule of visible(); track schedule.id) {
            <li class="chip" data-testid="schedule-chip">
              <span class="chip-title">{{ schedule.title }}</span>
              <span class="chip-meta">{{ describe(schedule) }} · {{ "@" + schedule.target }}</span>
              <span class="chip-next">
                {{ schedule.nextRunAt === null ? t("schedules.time.none") : t("schedules.strip.next", { when: until(schedule.nextRunAt) }) }}
                @if (schedule.lastRun; as run) {
                  ·
                  <button type="button" class="last" [class]="'last last--' + variant(run.status)" (click)="store.openThread(run.threadRootMessageId)">
                    {{ t("schedules.strip.last", { number: run.number, status: label(run.status) }) }}
                  </button>
                }
              </span>
            </li>
          }
        </ul>
      </section>
    }
  `,
  styles: `
    .strip {
      display: grid;
      gap: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--radius, 0.75rem);
      background: var(--card);
    }
    .strip-head {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .strip-head h3 {
      margin: 0;
      font-size: var(--text-sm);
      font-weight: 600;
    }
    .paused {
      color: var(--warning-fg);
      font-size: var(--text-xs);
    }
    .manage {
      margin-inline-start: auto;
      font-size: var(--text-sm);
    }
    .chips {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr));
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .chip {
      display: grid;
      gap: 0.125rem;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border: var(--border-width) dashed var(--border);
      border-radius: var(--control-radius);
      background: var(--background);
      min-inline-size: 0;
    }
    .chip-title {
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chip-meta,
    .chip-next {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .last {
      padding: 0;
      border: 0;
      background: none;
      font: inherit;
      cursor: pointer;
      text-decoration: underline;
      color: inherit;
    }
    .last--success {
      color: var(--success-fg);
    }
    .last--danger {
      color: var(--danger-fg);
    }
    .last--info {
      color: var(--info-fg);
    }
  `,
})
export class ScheduleStrip {
  protected readonly t = t;
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  private readonly schedules = inject(ProjectSchedules);
  private readonly clock = inject(Clock);
  protected readonly store = inject(ChatStore);

  protected readonly visible = computed(() =>
    this.schedules
      .schedules()
      .filter((schedule) => schedule.enabled)
      .sort((a, b) => (a.nextRunAt ?? "9").localeCompare(b.nextRunAt ?? "9")),
  );
  protected readonly paused = computed(() => this.schedules.schedules().filter((schedule) => !schedule.enabled && schedule.pausedReason !== null).length);

  constructor() {
    effect(() => {
      const workspaceId = this.workspaceId();
      const projectId = this.projectId();
      untracked(() => {
        this.schedules.watch(workspaceId, projectId);
      });
    });
  }

  protected describe(schedule: Schedule): string {
    return describeSchedule(schedule.trigger, schedule.timezone);
  }

  protected until(iso: string): string {
    return untilText(iso, this.clock.now());
  }

  protected label(status: JobStatus): string {
    return jobStatusDisplay({ status, changeSetStatus: null }).label;
  }

  protected variant(status: JobStatus): string {
    return jobStatusDisplay({ status, changeSetStatus: null }).variant;
  }
}
