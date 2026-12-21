import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from "@angular/core";
import { SCHEDULE_DEFAULT_TIMEZONE, ScheduleTrigger } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { browserTimeZone, DEFAULT_REPEAT, describeTrigger, REPEAT_MODES, type RepeatMode, type RepeatModel, repeatModeLabel, repeatModelOf, triggerOf, weekdayNames } from "../schedules/schedule-text";
import { boundedInt } from "./knowledge-source-model";

/** What the schedule control reports: `null` for "only when started by hand", and whether the input is valid. */
export interface SourceScheduleValue {
  readonly trigger: ScheduleTrigger | null;
  readonly timezone: string;
  readonly error: string | null;
}

/** Schedule of a source: only by hand, or repeated (daily, weekly, every n hours, cron). The presets share the text of the schedules. */
@Component({
  selector: "orca-knowledge-source-schedule",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="row" data-testid="source-schedule">
      <label>
        {{ t("schedules.form.repeat") }}
        <select (change)="setMode($event)" data-testid="source-schedule-mode">
          <option value="manual" [selected]="manual()">{{ t("knowledge.connectors.schedule.manual") }}</option>
          @for (mode of modes; track mode) {
            <option [value]="mode" [selected]="!manual() && repeat().mode === mode">{{ modeLabel(mode) }}</option>
          }
        </select>
      </label>
      @if (!manual()) {
        @switch (repeat().mode) {
          @case ("hourly") {
            <label>
              {{ t("schedules.form.minute") }}
              <input type="number" min="0" max="59" [value]="repeat().minute" (input)="patch({ minute: bounded($event, 0, 59, 0) })" />
            </label>
          }
          @case ("interval") {
            <label>
              {{ t("schedules.form.every") }}
              <input type="number" min="1" [value]="repeat().intervalValue" (input)="patch({ intervalValue: bounded($event, 1, 744, 1) })" data-testid="source-schedule-interval" />
            </label>
            <label>
              {{ t("schedules.form.unit") }}
              <select (change)="patch({ intervalUnit: text($event) === 'minutes' ? 'minutes' : 'hours' })">
                <option value="minutes" [selected]="repeat().intervalUnit === 'minutes'">{{ t("schedules.form.minutes") }}</option>
                <option value="hours" [selected]="repeat().intervalUnit === 'hours'">{{ t("schedules.form.hours") }}</option>
              </select>
            </label>
          }
          @case ("cron") {
            <label class="wide">
              {{ t("schedules.form.cron") }}
              <input type="text" class="mono" [value]="repeat().cron" (input)="patch({ cron: text($event) })" placeholder="0 3 * * *" spellcheck="false" />
            </label>
          }
          @default {
            @if (repeat().mode === "weekly") {
              <label>
                {{ t("schedules.form.weekday") }}
                <select (change)="patch({ weekday: bounded($event, 0, 6, 1) })">
                  @for (name of weekdays; track $index; let day = $index) {
                    <option [value]="day" [selected]="repeat().weekday === day">{{ name }}</option>
                  }
                </select>
              </label>
            }
            @if (repeat().mode === "monthly") {
              <label>
                {{ t("schedules.form.dayOfMonth") }}
                <input type="number" min="1" max="31" [value]="repeat().dayOfMonth" (input)="patch({ dayOfMonth: bounded($event, 1, 31, 1) })" />
              </label>
            }
            <label>
              {{ t("schedules.form.time") }}
              <input type="time" [value]="timeText()" (input)="setTime($event)" data-testid="source-schedule-time" />
            </label>
          }
        }
        @if (repeat().mode !== "interval") {
          <label>
            {{ t("schedules.form.timezone") }}
            <input type="text" [value]="timezone()" (input)="setZone($event)" autocomplete="off" />
          </label>
        }
      }
    </div>
    @if (error(); as problem) {
      <p class="field-error" role="alert" data-testid="source-schedule-error">{{ problem }}</p>
    } @else if (summary(); as text) {
      <p class="hint" data-testid="source-schedule-summary">{{ text }}</p>
    } @else {
      <p class="hint">{{ t("knowledge.connectors.schedule.manualHint") }}</p>
    }
  `,
  styles: `
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: end;
      gap: calc(var(--spacing) * 3);
    }
    label {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .row input[type="number"] {
      inline-size: 6rem;
    }
    .wide {
      flex: 1 1 14rem;
    }
    .mono {
      font-family: var(--font-mono);
    }
  `,
})
export class KnowledgeSourceSchedule {
  readonly trigger = input<ScheduleTrigger | null>(null);
  readonly zone = input<string>(SCHEDULE_DEFAULT_TIMEZONE);
  readonly valueChange = output<SourceScheduleValue>();

  protected readonly t = t;
  protected readonly modes: readonly RepeatMode[] = REPEAT_MODES;
  protected readonly weekdays = weekdayNames();
  protected readonly manual = signal(true);
  protected readonly repeat = signal<RepeatModel>(DEFAULT_REPEAT);
  protected readonly timezone = signal(browserTimeZone());

  protected readonly timeText = computed(() => `${String(this.repeat().hour).padStart(2, "0")}:${String(this.repeat().minute).padStart(2, "0")}`);
  private readonly parsed = computed(() => {
    if (this.manual()) {
      return { trigger: null, error: null } as const;
    }
    const result = ScheduleTrigger.safeParse(triggerOf(this.repeat()));
    return result.success ? ({ trigger: result.data, error: null } as const) : ({ trigger: null, error: result.error.issues[0]?.message ?? t("knowledge.connectors.schedule.invalid") } as const);
  });
  protected readonly error = computed(() => this.parsed().error);
  protected readonly summary = computed(() => {
    const trigger = this.parsed().trigger;
    return trigger === null ? null : describeTrigger(trigger);
  });

  constructor() {
    // Takes over the saved schedule when the form opens.
    effect(() => {
      const trigger = this.trigger();
      const zone = this.zone();
      untracked(() => {
        this.manual.set(trigger === null);
        if (trigger !== null) {
          this.repeat.set(repeatModelOf(trigger));
        }
        this.timezone.set(zone);
      });
    });
    effect(() => {
      const { trigger, error } = this.parsed();
      const timezone = this.timezone().trim();
      untracked(() => {
        this.valueChange.emit({ trigger, timezone: timezone === "" ? SCHEDULE_DEFAULT_TIMEZONE : timezone, error });
      });
    });
  }

  protected modeLabel(mode: RepeatMode): string {
    return repeatModeLabel(mode);
  }

  protected text(event: Event): string {
    const target = event.target;
    return target instanceof HTMLInputElement || target instanceof HTMLSelectElement ? target.value : "";
  }

  protected bounded(event: Event, min: number, max: number, fallback: number): number {
    return boundedInt(this.text(event), min, max, fallback);
  }

  protected patch(change: Partial<RepeatModel>): void {
    this.repeat.update((current) => ({ ...current, ...change }));
  }

  protected setMode(event: Event): void {
    const value = this.text(event);
    if (value === "manual") {
      this.manual.set(true);
      return;
    }
    const mode = REPEAT_MODES.find((candidate) => candidate === value) ?? "daily";
    this.manual.set(false);
    this.repeat.update((current) => ({ ...current, mode, cron: mode === "cron" && current.mode !== "cron" ? triggerCron(current) : current.cron }));
  }

  protected setTime(event: Event): void {
    const [hour, minute] = this.text(event).split(":");
    this.patch({ hour: boundedInt(hour ?? "", 0, 23, 3), minute: boundedInt(minute ?? "", 0, 59, 0) });
  }

  protected setZone(event: Event): void {
    this.timezone.set(this.text(event));
  }
}

/** The cron text of the current preset, as the starting point of the free cron field. */
function triggerCron(model: RepeatModel): string {
  const trigger = triggerOf(model);
  return trigger.kind === "cron" ? trigger.expression : model.cron;
}
