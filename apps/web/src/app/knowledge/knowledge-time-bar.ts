import { ChangeDetectionStrategy, Component, computed, input, output } from "@angular/core";
import { KnowledgeAsOf } from "@orca/protocol";
import { formatDate, t } from "../i18n/i18n";

/** Today in the browser's time zone as `YYYY-MM-DD`. */
export function todayValue(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${String(now.getFullYear())}-${month}-${day}`;
}

/** The `?asOf=` value, if it is a real date in the past; anything else means "today". */
export function asOfOf(value: string | null | undefined, today = todayValue()): string | undefined {
  return typeof value === "string" && KnowledgeAsOf.safeParse(value).success && value < today ? value : undefined;
}

/** The time travel picker of a knowledge base: a date, and a banner while the past is shown. */
@Component({
  selector: "orca-knowledge-time-bar",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class.past]": "asOf() !== undefined" },
  template: `
    @if (asOf(); as date) {
      <p class="text" role="status" data-testid="knowledge-asof-banner">
        <strong>{{ t("external.asOf.banner", { date: shown() }) }}</strong>
        <span>{{ t("external.asOf.bannerHint") }}</span>
      </p>
    }
    <div class="picker">
      <label for="knowledge-asof">{{ t("external.asOf.label") }}</label>
      <input id="knowledge-asof" type="date" [value]="asOf() ?? today" [max]="today" (change)="pick($event)" data-testid="knowledge-asof" />
      @if (asOf()) {
        <button type="button" class="btn btn-sm" (click)="changed.emit(undefined)" data-testid="knowledge-asof-reset">{{ t("external.asOf.reset") }}</button>
      }
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
      gap: calc(var(--spacing) * 2) calc(var(--spacing) * 4);
      margin-block-end: calc(var(--spacing) * 4);
    }
    :host(.past) {
      justify-content: space-between;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border: var(--border-width) solid color-mix(in oklch, var(--warning-fg) 45%, transparent);
      border-radius: var(--card-radius);
      background: var(--warning-bg);
      color: var(--warning-fg);
    }
    .text {
      display: grid;
      margin: 0;
      font-size: var(--text-sm);
    }
    .picker {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      font-size: var(--text-sm);
    }
    .picker input {
      inline-size: auto;
    }
  `,
})
export class KnowledgeTimeBar {
  readonly asOf = input.required<string | undefined>();
  readonly changed = output<string | undefined>();

  protected readonly t = t;
  protected readonly today = todayValue();
  protected readonly shown = computed(() => {
    const date = this.asOf();
    return date === undefined ? "" : formatDate(`${date}T12:00:00`, { dateStyle: "long" });
  });

  protected pick(event: Event): void {
    const target = event.target;
    this.changed.emit(asOfOf(target instanceof HTMLInputElement ? target.value : null, this.today));
  }
}
