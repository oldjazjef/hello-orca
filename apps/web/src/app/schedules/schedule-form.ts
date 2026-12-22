import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from "@angular/core";
import {
  cronProblem,
  nextScheduleRuns,
  SCHEDULE_MAX_INTERVAL_MINUTES,
  SCHEDULE_MIN_GAP_MINUTES,
  SCHEDULE_PAUSE_AFTER_FAILURES_MAX,
  type Schedule,
  type ScheduleCatchUp,
  type ScheduleInputFields,
  type ScheduleOverlap,
} from "@orca/protocol";
import { ChatStore } from "../chat/chat-store";
import { MentionField, type MentionScope } from "../chat/mention-field";
import { formatDateTime, t } from "../i18n/i18n";
import { browserTimeZone, DEFAULT_REPEAT, REPEAT_MODES, type RepeatMode, type RepeatModel, repeatModeLabel, repeatModelOf, timeZones, triggerOf, weekdayNames } from "./schedule-text";

function valueOf(event: Event): string {
  const target = event.target;
  return target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement ? target.value : "";
}

function checkedOf(event: Event): boolean {
  return event.target instanceof HTMLInputElement && event.target.checked;
}

function bounded(text: string, min: number, max: number, fallback: number): number {
  const number = Number.parseInt(text, 10);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

/**
 * Editor of one schedule: what (title, target, task), when (presets, interval or cron, time zone) and how (overlap,
 * catching up, pause after failures). Shows the next runs as a preview.
 */
@Component({
  selector: "orca-schedule-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MentionField],
  template: `
    <form class="card form" (submit)="submit($event)" novalidate data-testid="schedule-form">
      <h3 class="form-title">{{ schedule() === null ? t("schedules.form.newHeading") : t("schedules.form.editHeading") }}</h3>
      <div class="row">
        <label>
          {{ t("schedules.form.title") }}
          <input type="text" [value]="title()" (input)="title.set(value($event))" [placeholder]="t('schedules.form.titlePlaceholder')" maxlength="120" data-testid="schedule-title" />
        </label>
        <label>
          {{ t("schedules.form.target") }}
          <input type="text" [value]="target()" (input)="target.set(value($event))" list="schedule-targets" autocomplete="off" placeholder="dev" data-testid="schedule-target" />
          <datalist id="schedule-targets">
            @for (option of targets(); track option.handle) {
              <option [value]="option.handle">{{ option.label }}</option>
            }
          </datalist>
        </label>
      </div>
      <label>
        {{ t("schedules.form.instruction") }}
        <textarea rows="3" [orcaMentions]="scope()" [value]="instruction()" (input)="instruction.set(value($event))" [placeholder]="t('schedules.form.instructionPlaceholder')" maxlength="4000" data-testid="schedule-instruction"></textarea>
      </label>

      <fieldset class="when">
        <legend>{{ t("schedules.form.when") }}</legend>
        <div class="row">
          <label>
            {{ t("schedules.form.repeat") }}
            <select [value]="repeat().mode" (change)="setMode(value($event))" data-testid="schedule-mode">
              @for (mode of modes; track mode) {
                <option [value]="mode" [selected]="repeat().mode === mode">{{ modeLabel(mode) }}</option>
              }
            </select>
          </label>
          @switch (repeat().mode) {
            @case ("hourly") {
              <label>
                {{ t("schedules.form.minute") }}
                <input type="number" min="0" max="59" [value]="repeat().minute" (input)="patch({ minute: bounded(value($event), 0, 59, 0) })" data-testid="schedule-minute" />
              </label>
            }
            @case ("interval") {
              <label>
                {{ t("schedules.form.every") }}
                <input type="number" min="1" [value]="repeat().intervalValue" (input)="patch({ intervalValue: bounded(value($event), 1, maxInterval, 1) })" data-testid="schedule-interval" />
              </label>
              <label>
                {{ t("schedules.form.unit") }}
                <select [value]="repeat().intervalUnit" (change)="patch({ intervalUnit: value($event) === 'minutes' ? 'minutes' : 'hours' })" data-testid="schedule-unit">
                  <option value="minutes" [selected]="repeat().intervalUnit === 'minutes'">{{ t("schedules.form.minutes") }}</option>
                  <option value="hours" [selected]="repeat().intervalUnit === 'hours'">{{ t("schedules.form.hours") }}</option>
                </select>
              </label>
            }
            @case ("cron") {
              <label class="wide">
                {{ t("schedules.form.cron") }}
                <input type="text" class="mono" [value]="repeat().cron" (input)="patch({ cron: value($event) })" placeholder="0 3 * * *" spellcheck="false" data-testid="schedule-cron" />
              </label>
            }
            @default {
              @if (repeat().mode === "weekly") {
                <label>
                  {{ t("schedules.form.weekday") }}
                  <select [value]="repeat().weekday" (change)="patch({ weekday: bounded(value($event), 0, 6, 1) })" data-testid="schedule-weekday">
                    @for (name of weekdays(); track $index; let day = $index) {
                      <option [value]="day" [selected]="repeat().weekday === day">{{ name }}</option>
                    }
                  </select>
                </label>
              }
              @if (repeat().mode === "monthly") {
                <label>
                  {{ t("schedules.form.dayOfMonth") }}
                  <input type="number" min="1" max="31" [value]="repeat().dayOfMonth" (input)="patch({ dayOfMonth: bounded(value($event), 1, 31, 1) })" data-testid="schedule-day" />
                </label>
              }
              <label>
                {{ t("schedules.form.time") }}
                <input type="time" [value]="timeText()" (input)="setTime(value($event))" data-testid="schedule-time" />
              </label>
            }
          }
          @if (repeat().mode !== "interval") {
            <label>
              {{ t("schedules.form.timezone") }}
              <input type="text" [value]="timezone()" (input)="timezone.set(value($event))" list="schedule-zones" autocomplete="off" data-testid="schedule-timezone" />
              <datalist id="schedule-zones">
                @for (zone of zones(); track zone) {
                  <option [value]="zone"></option>
                }
              </datalist>
            </label>
          }
        </div>
        @if (repeat().mode === "cron") {
          <p class="hint">{{ t("schedules.form.cronHint") }}</p>
        }
        @if (triggerError(); as problem) {
          <p class="field-error" role="alert" data-testid="schedule-trigger-error">{{ problem }}</p>
        } @else if (preview().length > 0) {
          <p class="preview" data-testid="schedule-preview">
            <span class="preview-label">{{ t("schedules.form.preview") }}</span>
            @for (run of preview(); track run) {
              <span class="preview-run">{{ run }}</span>
            }
          </p>
        }
      </fieldset>

      <details class="advanced" [open]="advancedOpen()">
        <summary>{{ t("schedules.form.advanced") }}</summary>
        <div class="row">
          <label>
            {{ t("schedules.form.overlap") }}
            <select [value]="overlap()" (change)="overlap.set(overlapOf(value($event)))" data-testid="schedule-overlap">
              <option value="skip" [selected]="overlap() === 'skip'">{{ t("schedules.overlap.skip") }}</option>
              <option value="queue" [selected]="overlap() === 'queue'">{{ t("schedules.overlap.queue") }}</option>
              <option value="parallel" [selected]="overlap() === 'parallel'">{{ t("schedules.overlap.parallel") }}</option>
            </select>
          </label>
          <label>
            {{ t("schedules.form.catchUp") }}
            <select [value]="catchUp()" (change)="catchUp.set(value($event) === 'skip' ? 'skip' : 'once')" data-testid="schedule-catch-up">
              <option value="once" [selected]="catchUp() === 'once'">{{ t("schedules.catchUp.once") }}</option>
              <option value="skip" [selected]="catchUp() === 'skip'">{{ t("schedules.catchUp.skip") }}</option>
            </select>
          </label>
          <label>
            {{ t("schedules.form.pauseAfter") }}
            <input type="number" min="0" [max]="maxPause" [value]="pauseAfterFailures()" (input)="pauseAfterFailures.set(bounded(value($event), 0, maxPause, 3))" data-testid="schedule-pause-after" />
          </label>
        </div>
        <p class="hint">{{ t("schedules.form.advancedHint") }}</p>
      </details>

      <label class="checkbox">
        <input type="checkbox" [checked]="enabled()" (change)="enabled.set(checked($event))" data-testid="schedule-enabled" />
        <span>{{ t("schedules.form.enabled") }}</span>
      </label>

      @if (error(); as message) {
        <p class="field-error" role="alert" data-testid="schedule-form-error">{{ message }}</p>
      }
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving() || !valid()" data-testid="schedule-save">{{ t("schedules.form.save") }}</button>
        <button type="button" class="btn" (click)="cancelled.emit()" data-testid="schedule-cancel">{{ t("schedules.form.cancel") }}</button>
      </div>
    </form>
  `,
  styles: `
    .form-title {
      margin: 0;
      font-size: var(--text-base);
    }
    .row {
      display: grid;
      gap: calc(var(--spacing) * 3);
      grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
      align-items: end;
    }
    label {
      display: grid;
      gap: calc(var(--spacing) * 1);
      font-weight: 500;
    }
    label.checkbox {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      font-weight: 400;
    }
    .wide {
      grid-column: span 2;
    }
    .mono {
      font-family: var(--font-mono, monospace);
    }
    fieldset {
      display: grid;
      gap: calc(var(--spacing) * 3);
      margin: 0;
      padding: calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
    }
    legend {
      padding: 0 calc(var(--spacing) * 1);
      font-weight: 600;
    }
    .preview {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
      align-items: center;
      margin: 0;
      font-size: var(--text-sm);
    }
    .preview-label {
      color: var(--muted-foreground);
    }
    .preview-run {
      padding: 0.0625rem calc(var(--spacing) * 2);
      border-radius: var(--pill-radius);
      background: var(--muted);
      font-variant-numeric: tabular-nums;
    }
    .advanced {
      display: grid;
      gap: calc(var(--spacing) * 3);
    }
    .advanced summary {
      cursor: pointer;
      font-weight: 600;
      margin-block-end: calc(var(--spacing) * 2);
    }
    .actions {
      display: flex;
      gap: calc(var(--spacing) * 3);
      flex-wrap: wrap;
    }
    @media (max-width: 40rem) {
      .wide {
        grid-column: auto;
      }
    }
  `,
})
export class ScheduleForm {
  protected readonly t = t;
  /** Project whose references, boards and files the task can point to with `@`. */
  readonly scope = input<MentionScope | null>(null);
  protected readonly value = valueOf;
  protected readonly checked = checkedOf;
  protected readonly bounded = bounded;
  protected readonly modes = REPEAT_MODES;
  protected readonly maxPause = SCHEDULE_PAUSE_AFTER_FAILURES_MAX;
  protected readonly maxInterval = SCHEDULE_MAX_INTERVAL_MINUTES;
  private readonly store = inject(ChatStore, { optional: true });

  /** The schedule being edited; `null` for a new one. */
  readonly schedule = input<Schedule | null>(null);
  readonly saving = input(false);
  readonly error = input<string | null>(null);
  readonly saved = output<ScheduleInputFields>();
  readonly cancelled = output();

  protected readonly title = signal("");
  protected readonly target = signal("");
  protected readonly instruction = signal("");
  protected readonly repeat = signal<RepeatModel>(DEFAULT_REPEAT);
  protected readonly timezone = signal(browserTimeZone());
  protected readonly enabled = signal(true);
  protected readonly overlap = signal<ScheduleOverlap>("skip");
  protected readonly catchUp = signal<ScheduleCatchUp>("once");
  protected readonly pauseAfterFailures = signal(3);
  protected readonly advancedOpen = signal(false);

  protected readonly weekdays = computed(() => weekdayNames());
  protected readonly zones = computed(() => timeZones(this.timezone()));
  protected readonly targets = computed(() => (this.store?.candidates() ?? []).filter((candidate) => candidate.kind === "agent" || candidate.kind === "team"));
  protected readonly timeText = computed(() => `${String(this.repeat().hour).padStart(2, "0")}:${String(this.repeat().minute).padStart(2, "0")}`);
  protected readonly trigger = computed(() => triggerOf(this.repeat()));
  protected readonly triggerError = computed(() => {
    const trigger = this.trigger();
    if (trigger.kind === "interval") {
      return trigger.minutes < SCHEDULE_MIN_GAP_MINUTES ? t("schedules.form.tooOften", { minutes: SCHEDULE_MIN_GAP_MINUTES }) : undefined;
    }
    return cronProblem(trigger.expression) === undefined ? undefined : t("schedules.form.invalidCron", { minutes: SCHEDULE_MIN_GAP_MINUTES });
  });
  protected readonly preview = computed(() => {
    if (this.triggerError() !== undefined) {
      return [];
    }
    const zone = this.repeat().mode === "interval" ? "UTC" : this.timezone().trim();
    try {
      return nextScheduleRuns(this.trigger(), zone, new Date(), 3).map((run) => formatDateTime(run, { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" }));
    } catch {
      return [];
    }
  });
  protected readonly valid = computed(() => this.title().trim() !== "" && this.target().trim() !== "" && this.instruction().trim() !== "" && this.triggerError() === undefined);

  constructor() {
    effect(() => {
      const schedule = this.schedule();
      untracked(() => {
        if (schedule === null) {
          return;
        }
        this.title.set(schedule.title);
        this.target.set(schedule.target);
        this.instruction.set(schedule.instruction);
        this.repeat.set(repeatModelOf(schedule.trigger));
        this.timezone.set(schedule.timezone);
        this.enabled.set(schedule.enabled);
        this.overlap.set(schedule.overlap);
        this.catchUp.set(schedule.catchUp);
        this.pauseAfterFailures.set(schedule.pauseAfterFailures);
        this.advancedOpen.set(schedule.overlap !== "skip" || schedule.catchUp !== "once" || schedule.pauseAfterFailures !== 3);
      });
    });
  }

  protected modeLabel(mode: RepeatMode): string {
    return repeatModeLabel(mode);
  }

  protected overlapOf(value: string): ScheduleOverlap {
    return value === "queue" || value === "parallel" ? value : "skip";
  }

  protected patch(change: Partial<RepeatModel>): void {
    this.repeat.update((current) => ({ ...current, ...change }));
  }

  protected setMode(value: string): void {
    const mode = REPEAT_MODES.find((candidate) => candidate === value) ?? "daily";
    // Switching to cron keeps what was chosen so far as a starting point.
    this.repeat.update((current) => {
      const trigger = triggerOf(current);
      return { ...current, mode, cron: mode === "cron" && trigger.kind === "cron" ? trigger.expression : current.cron };
    });
  }

  protected setTime(value: string): void {
    const [hour, minute] = value.split(":");
    this.patch({ hour: bounded(hour ?? "", 0, 23, 0), minute: bounded(minute ?? "", 0, 59, 0) });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    if (!this.valid()) {
      return;
    }
    this.saved.emit({
      title: this.title().trim(),
      instruction: this.instruction().trim(),
      target: this.target().trim().replace(/^@/, ""),
      trigger: this.trigger(),
      timezone: this.repeat().mode === "interval" ? this.timezone().trim() || browserTimeZone() : this.timezone().trim(),
      enabled: this.enabled(),
      overlap: this.overlap(),
      catchUp: this.catchUp(),
      pauseAfterFailures: this.pauseAfterFailures(),
    });
  }
}
