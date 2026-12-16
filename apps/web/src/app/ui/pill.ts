import { ChangeDetectionStrategy, Component, input } from "@angular/core";

export type PillVariant = "neutral" | "info" | "success" | "warning" | "danger" | "purple";

/** Soft, tinted status display. The meaning is always in the text too, never only in the colour. */
@Component({
  selector: "orca-pill",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class]": "'pill pill--' + variant()" },
  template: `<ng-content />`,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      padding: 0.0625rem 0.625rem;
      border-radius: var(--pill-radius);
      font-size: var(--text-xs);
      font-weight: 600;
      line-height: 1.5;
      white-space: nowrap;
      background: var(--neutral-bg);
      color: var(--neutral-fg);
    }
    :host(.pill--info) {
      background: var(--info-bg);
      color: var(--info-fg);
    }
    :host(.pill--success) {
      background: var(--success-bg);
      color: var(--success-fg);
    }
    :host(.pill--warning) {
      background: var(--warning-bg);
      color: var(--warning-fg);
    }
    :host(.pill--danger) {
      background: var(--danger-bg);
      color: var(--danger-fg);
    }
    :host(.pill--purple) {
      background: var(--purple-bg);
      color: var(--purple-fg);
    }
  `,
})
export class Pill {
  readonly variant = input<PillVariant>("neutral");
}
