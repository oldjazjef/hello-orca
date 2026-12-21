import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";
import { formatNumber } from "../i18n/i18n";
import { usedPercent } from "./knowledge-source-model";

/** A counter against its limit: "Extraction jobs today 2 / 3" with a bar; warns when the limit is reached. */
@Component({
  selector: "orca-knowledge-usage",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="line">
      <span class="label">{{ label() }}</span>
      <span class="value" [class.full]="full()">{{ number(used()) }} / {{ number(limit()) }}</span>
    </div>
    <div class="meter" [class.meter--full]="full()" role="progressbar" [attr.aria-label]="label()" aria-valuemin="0" [attr.aria-valuemax]="limit()" [attr.aria-valuenow]="used()">
      <span [style.inline-size.%]="percent()"></span>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 1);
      min-inline-size: 0;
    }
    .line {
      display: flex;
      justify-content: space-between;
      gap: calc(var(--spacing) * 2);
      font-size: var(--text-xs);
      color: var(--muted-foreground);
    }
    .value {
      font-variant-numeric: tabular-nums;
      color: var(--foreground);
      font-weight: 600;
    }
    .value.full {
      color: var(--warning-fg);
    }
    .meter--full > span {
      background: var(--warning-fg);
    }
  `,
})
export class KnowledgeUsage {
  readonly label = input.required<string>();
  readonly used = input.required<number>();
  readonly limit = input.required<number>();

  protected readonly percent = computed(() => usedPercent(this.used(), this.limit()));
  protected readonly full = computed(() => this.limit() > 0 && this.used() >= this.limit());

  protected number(value: number): string {
    return formatNumber(value);
  }
}
