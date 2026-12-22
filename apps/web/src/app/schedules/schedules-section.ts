import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { type JobStatus, SCHEDULE_MIN_GAP_MINUTES, SCHEDULES_MAX_PER_PROJECT, type Schedule, type ScheduleInputFields } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { jobStatusDisplay } from "../chat/job-labels";
import { t } from "../i18n/i18n";
import { compactDuration } from "../shell/runs/runs";
import { Clock } from "../ui/clock";
import { Pill, type PillVariant } from "../ui/pill";
import { ProjectSchedules } from "./project-schedules";
import { ScheduleForm } from "./schedule-form";
import { describeSchedule, nextRunText } from "./schedule-text";

/** What the section shows below the list: nothing, the form for a new schedule or for an existing one. */
type Editing = { readonly kind: "none" } | { readonly kind: "new" } | { readonly kind: "edit"; readonly schedule: Schedule };

/**
 * Settings → Schedules: recurring jobs of the project. Everybody sees them; owners and admins create, change, switch,
 * start and delete them and decide whether the coordinator may manage them as well.
 */
@Component({
  selector: "orca-schedules-section",
  imports: [ScheduleForm, Pill, RouterLink],
  providers: [ProjectSchedules],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack" aria-labelledby="schedules-heading" data-testid="schedules-section">
      <div class="head">
        <div>
          <h2 id="schedules-heading">{{ t("schedules.heading") }}</h2>
          <p class="hint">{{ t("schedules.description") }}</p>
        </div>
        @if (canEdit() && editing().kind === "none") {
          <button type="button" class="btn btn-primary" [disabled]="store.schedules().length >= max" (click)="editing.set({ kind: 'new' })" data-testid="schedule-new">
            {{ t("schedules.add") }}
          </button>
        }
      </div>

      @if (store.loadError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
      @if (actionError(); as message) {
        <p class="field-error" role="alert" data-testid="schedule-action-error">{{ message }}</p>
      }

      @if (editing().kind === "new") {
        <orca-schedule-form [scope]="{ workspaceId: workspaceId(), projectId: projectId() }" [saving]="saving()" [error]="formError()" (saved)="create($event)" (cancelled)="closeForm()" />
      }

      @if (store.loaded() && store.schedules().length === 0 && editing().kind !== "new") {
        <div class="card card--dashed empty" data-testid="schedules-empty">
          <p>{{ t("schedules.empty") }}</p>
          <p class="hint">{{ t("schedules.emptyExamples") }}</p>
        </div>
      }

      <ul class="list">
        @for (schedule of store.schedules(); track schedule.id) {
          <li class="card item" [class.item--off]="!schedule.enabled" data-testid="schedule-item">
            @if (editing().kind === "edit" && editedId() === schedule.id) {
              <orca-schedule-form [scope]="{ workspaceId: workspaceId(), projectId: projectId() }" [schedule]="schedule" [saving]="saving()" [error]="formError()" (saved)="update(schedule, $event)" (cancelled)="closeForm()" />
            } @else {
              <div class="item-head">
                <div class="item-title">
                  <h3>{{ schedule.title }}</h3>
                  <orca-pill [variant]="stateVariant(schedule)" data-testid="schedule-state">{{ stateLabel(schedule) }}</orca-pill>
                  @if (schedule.createdBy.kind === "coordinator") {
                    <orca-pill variant="purple">{{ t("schedules.byCoordinator") }}</orca-pill>
                  }
                </div>
                @if (canEdit()) {
                  <label class="switch" [attr.title]="schedule.enabled ? t('schedules.switchOff') : t('schedules.switchOn')">
                    <input type="checkbox" role="switch" [checked]="schedule.enabled" [disabled]="busyId() === schedule.id" (change)="toggle(schedule, $event)" data-testid="schedule-toggle" />
                    <span class="sr-only">{{ t("schedules.enabledLabel", { title: schedule.title }) }}</span>
                  </label>
                }
              </div>
              <p class="when"><strong>{{ describe(schedule) }}</strong> · {{ "@" + schedule.target }}</p>
              <p class="instruction">{{ schedule.instruction }}</p>
              <dl class="facts">
                <dt>{{ t("schedules.nextRun") }}</dt>
                <dd data-testid="schedule-next">{{ schedule.enabled ? nextRun(schedule) : t("schedules.time.off") }}</dd>
                <dt>{{ t("schedules.lastRun") }}</dt>
                <dd data-testid="schedule-last">
                  @if (schedule.lastRun; as run) {
                    <a [routerLink]="['/w', workspaceId(), 'p', projectId()]" [queryParams]="{ job: run.jobId }">#{{ run.number }}</a>
                    <orca-pill [variant]="runVariant(run.status)">{{ runLabel(run.status) }}</orca-pill>
                    <span class="muted">{{ ago(run.createdAt) }}</span>
                  } @else {
                    <span class="muted">{{ t("schedules.neverRan") }}</span>
                  }
                </dd>
                @if (schedule.consecutiveFailures > 0) {
                  <dt>{{ t("schedules.failures") }}</dt>
                  <dd class="warn">{{ schedule.pauseAfterFailures > 0 ? t("schedules.failuresOf", { count: schedule.consecutiveFailures, limit: schedule.pauseAfterFailures }) : t("schedules.failuresCount", { count: schedule.consecutiveFailures }) }}</dd>
                }
                @if (schedule.lastSkipReason !== null) {
                  <dt>{{ t("schedules.note") }}</dt>
                  <dd class="muted" data-testid="schedule-skip">{{ skipText(schedule.lastSkipReason) }}</dd>
                }
              </dl>
              @if (canEdit()) {
                <div class="actions">
                  <button type="button" class="btn btn-sm" [disabled]="busyId() === schedule.id" (click)="runNow(schedule)" data-testid="schedule-run">{{ t("schedules.runNow") }}</button>
                  <button type="button" class="btn btn-sm" (click)="edit(schedule)" data-testid="schedule-edit">{{ t("schedules.edit") }}</button>
                  @if (confirmId() === schedule.id) {
                    <span class="confirm">
                      {{ t("schedules.deleteConfirm") }}
                      <button type="button" class="btn btn-sm btn-destructive" [disabled]="busyId() === schedule.id" (click)="remove(schedule)" data-testid="schedule-delete-confirm">{{ t("schedules.delete") }}</button>
                      <button type="button" class="btn btn-sm btn-ghost" (click)="confirmId.set(null)">{{ t("schedules.form.cancel") }}</button>
                    </span>
                  } @else {
                    <button type="button" class="btn btn-sm btn-ghost" (click)="confirmId.set(schedule.id)" data-testid="schedule-delete">{{ t("schedules.delete") }}</button>
                  }
                </div>
              }
            }
          </li>
        }
      </ul>

      @if (store.settings(); as settings) {
        <div class="card stack" data-testid="schedule-settings">
          <h3 class="card-title">{{ t("schedules.settings.heading") }}</h3>
          <label class="checkbox">
            <input type="checkbox" [checked]="settings.coordinatorMayManage" [disabled]="!canEdit() || settingsSaving()" (change)="setCoordinator($event)" data-testid="schedule-coordinator" />
            <span>{{ t("schedules.settings.coordinator") }}</span>
          </label>
          <p class="hint">{{ t("schedules.settings.coordinatorHint") }}</p>
          <p class="hint">{{ t("schedules.settings.limits", { max: max, minutes: minGap }) }}</p>
        </div>
      }
    </section>
  `,
  styles: `
    .head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: calc(var(--spacing) * 4);
    }
    .head h2 {
      margin: 0;
    }
    .list {
      display: grid;
      gap: calc(var(--spacing) * 3);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .item {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .item--off {
      opacity: 0.8;
    }
    .item-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: calc(var(--spacing) * 3);
    }
    .item-title {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
      min-inline-size: 0;
    }
    .item-title h3 {
      margin: 0;
      font-size: var(--text-base);
    }
    .when,
    .instruction {
      margin: 0;
    }
    .instruction {
      color: var(--muted-foreground);
      white-space: pre-line;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: calc(var(--spacing) * 1) calc(var(--spacing) * 4);
      margin: 0;
      font-size: var(--text-sm);
    }
    .facts dt {
      color: var(--muted-foreground);
    }
    .facts dd {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
      margin: 0;
    }
    .warn {
      color: var(--warning-fg);
    }
    .actions {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
    .confirm {
      display: inline-flex;
      align-items: center;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
      font-size: var(--text-sm);
    }
    .switch input {
      inline-size: 2.5rem;
      block-size: 1.4rem;
      appearance: none;
      border-radius: 999px;
      background: var(--muted);
      border: var(--border-width) solid var(--border);
      position: relative;
      cursor: pointer;
      transition: background 0.15s;
    }
    .switch input::after {
      content: "";
      position: absolute;
      inset-block-start: 0.15rem;
      inset-inline-start: 0.15rem;
      inline-size: 1rem;
      block-size: 1rem;
      border-radius: 50%;
      background: var(--card);
      box-shadow: var(--shadow-xs);
      transition: transform 0.15s;
    }
    .switch input:checked {
      background: var(--primary);
      border-color: var(--primary);
    }
    .switch input:checked::after {
      transform: translateX(1.05rem);
    }
    .switch input:focus-visible {
      outline: var(--focus-width) solid var(--ring);
      outline-offset: var(--focus-offset);
    }
    .empty p {
      margin: 0;
    }
    @media (max-width: 40rem) {
      .head {
        flex-direction: column;
      }
    }
  `,
})
export class SchedulesSection {
  protected readonly t = t;
  protected readonly max = SCHEDULES_MAX_PER_PROJECT;
  protected readonly minGap = SCHEDULE_MIN_GAP_MINUTES;
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly canEdit = input(false);

  protected readonly store = inject(ProjectSchedules);
  private readonly api = inject(ApiClient);
  private readonly clock = inject(Clock);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly editing = signal<Editing>({ kind: "none" });
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly busyId = signal<string | null>(null);
  protected readonly confirmId = signal<string | null>(null);
  protected readonly settingsSaving = signal(false);

  constructor() {
    effect(() => {
      const workspaceId = this.workspaceId();
      const projectId = this.projectId();
      untracked(() => {
        this.store.watch(workspaceId, projectId);
      });
    });
  }

  protected editedId(): string | null {
    const editing = this.editing();
    return editing.kind === "edit" ? editing.schedule.id : null;
  }

  protected describe(schedule: Schedule): string {
    return describeSchedule(schedule.trigger, schedule.timezone);
  }

  protected nextRun(schedule: Schedule): string {
    return nextRunText(schedule.nextRunAt, this.clock.now());
  }

  protected ago(iso: string): string {
    return t("shell.runs.ago", { duration: compactDuration(this.clock.now() - Date.parse(iso)) });
  }

  protected stateLabel(schedule: Schedule): string {
    if (schedule.enabled) {
      return t("schedules.state.on");
    }
    switch (schedule.pausedReason) {
      case "failures":
        return t("schedules.state.pausedFailures");
      case "target_missing":
        return t("schedules.state.pausedTarget");
      case null:
        return t("schedules.state.off");
    }
  }

  protected stateVariant(schedule: Schedule): PillVariant {
    return schedule.enabled ? "success" : schedule.pausedReason === null ? "neutral" : "warning";
  }

  protected runLabel(status: JobStatus): string {
    return jobStatusDisplay({ status, changeSetStatus: null }).label;
  }

  protected runVariant(status: JobStatus): PillVariant {
    return jobStatusDisplay({ status, changeSetStatus: null }).variant;
  }

  protected skipText(reason: string): string {
    switch (reason) {
      case "previous_running":
        return t("schedules.skip.previousRunning");
      case "waiting_for_previous":
        return t("schedules.skip.waiting");
      case "missed":
        return t("schedules.skip.missed");
      default:
        return reason;
    }
  }

  protected edit(schedule: Schedule): void {
    this.formError.set(null);
    this.editing.set({ kind: "edit", schedule });
  }

  protected closeForm(): void {
    this.formError.set(null);
    this.editing.set({ kind: "none" });
  }

  protected create(input: ScheduleInputFields): void {
    this.saving.set(true);
    this.formError.set(null);
    this.api
      .createSchedule(this.workspaceId(), this.projectId(), input)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (schedule) => {
          this.saving.set(false);
          this.store.upsert(schedule);
          this.editing.set({ kind: "none" });
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.formError.set(apiErrorMessage(error, t("schedules.saveFailed")));
        },
      });
  }

  protected update(schedule: Schedule, input: ScheduleInputFields): void {
    this.saving.set(true);
    this.formError.set(null);
    this.api
      .updateSchedule(this.workspaceId(), this.projectId(), schedule.id, input)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (saved) => {
          this.saving.set(false);
          this.store.upsert(saved);
          this.editing.set({ kind: "none" });
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.formError.set(apiErrorMessage(error, t("schedules.saveFailed")));
        },
      });
  }

  protected toggle(schedule: Schedule, event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    const { title, instruction, target: handle, trigger, timezone, overlap, catchUp, pauseAfterFailures } = schedule;
    this.act(schedule, this.api.updateSchedule(this.workspaceId(), this.projectId(), schedule.id, { title, instruction, target: handle, trigger, timezone, overlap, catchUp, pauseAfterFailures, enabled: target.checked }), () => {
      target.checked = schedule.enabled;
    });
  }

  protected runNow(schedule: Schedule): void {
    this.act(schedule, this.api.runSchedule(this.workspaceId(), this.projectId(), schedule.id));
  }

  protected remove(schedule: Schedule): void {
    this.busyId.set(schedule.id);
    this.actionError.set(null);
    this.api
      .deleteSchedule(this.workspaceId(), this.projectId(), schedule.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busyId.set(null);
          this.confirmId.set(null);
          this.store.drop(schedule.id);
        },
        error: (error: unknown) => {
          this.busyId.set(null);
          this.actionError.set(apiErrorMessage(error, t("schedules.actionFailed")));
        },
      });
  }

  protected setCoordinator(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    this.settingsSaving.set(true);
    this.actionError.set(null);
    this.api
      .updateScheduleSettings(this.workspaceId(), this.projectId(), { coordinatorMayManage: target.checked })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.settingsSaving.set(false);
          this.store.settings.set(settings);
        },
        error: (error: unknown) => {
          this.settingsSaving.set(false);
          target.checked = !target.checked;
          this.actionError.set(apiErrorMessage(error, t("schedules.actionFailed")));
        },
      });
  }

  private act(schedule: Schedule, request: ReturnType<ApiClient["runSchedule"]>, onError?: () => void): void {
    this.busyId.set(schedule.id);
    this.actionError.set(null);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (saved) => {
        this.busyId.set(null);
        this.store.upsert(saved);
      },
      error: (error: unknown) => {
        this.busyId.set(null);
        onError?.();
        this.actionError.set(apiErrorMessage(error, t("schedules.actionFailed")));
      },
    });
  }
}
