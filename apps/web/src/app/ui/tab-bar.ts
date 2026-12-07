import { ChangeDetectionStrategy, Component, ElementRef, input, output, viewChildren } from "@angular/core";

/** Ein Reiter; `id` steht in den IDs von Reiter (`tab-<id>`) und Tafel (`panel-<id>`). */
export interface TabItem {
  readonly id: string;
  readonly label: string;
}

/**
 * Reiterleiste (WAI-ARIA-Tabs) mit Unterstreichung in der Primärfarbe. Pfeiltasten wechseln den Reiter, Pos1 und
 * Ende springen an Anfang und Ende. Nur der aktive Reiter liegt in der Tab-Reihenfolge; die Auswahl macht die Seite.
 */
@Component({
  selector: "orca-tab-bar",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tablist" [class.tablist--pills]="variant() === 'pills'" role="tablist" [attr.aria-label]="label()">
      @for (tab of tabs(); track tab.id) {
        <button
          #tabButton
          type="button"
          role="tab"
          class="tab"
          [attr.id]="'tab-' + tab.id"
          [attr.aria-controls]="'panel-' + tab.id"
          [attr.aria-selected]="tab.id === active()"
          [attr.tabindex]="tab.id === active() ? 0 : -1"
          [class.active]="tab.id === active()"
          [attr.data-testid]="'tab-' + tab.id"
          (click)="selected.emit(tab.id)"
          (keydown)="onKeydown($event)"
        >
          {{ tab.label }}
        </button>
      }
    </div>
  `,
  styles: `
    .tablist {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 1);
      border-block-end: var(--border-width) solid var(--border);
    }
    .tab {
      margin-block-end: calc(var(--border-width) * -1);
      min-block-size: var(--size-target);
      padding: 0 calc(var(--spacing) * 3);
      border: 0;
      border-block-end: calc(var(--border-width) * 2) solid transparent;
      background: transparent;
      color: var(--muted-foreground);
      font-size: var(--text-sm);
      font-weight: 500;
      cursor: pointer;
    }
    .tab:hover {
      color: var(--foreground);
    }
    .tab.active {
      color: var(--primary);
      border-block-end-color: var(--primary);
      font-weight: 600;
    }
    .tablist--pills {
      border-block-end: 0;
      flex-wrap: nowrap;
    }
    .tablist--pills .tab {
      margin: 0;
      border: 0;
      border-radius: var(--control-radius);
    }
    .tablist--pills .tab.active {
      background: var(--accent);
      color: var(--accent-foreground);
    }
  `,
})
export class TabBar {
  readonly tabs = input.required<readonly TabItem[]>();
  readonly active = input.required<string>();
  readonly label = input<string>("Bereiche");
  /** `underline`: Unterstreichung; `pills`: getönter Hintergrund (Projektkopf). */
  readonly variant = input<"underline" | "pills">("underline");
  readonly selected = output<string>();

  private readonly buttons = viewChildren<ElementRef<HTMLButtonElement>>("tabButton");

  protected onKeydown(event: KeyboardEvent): void {
    const items = this.tabs();
    const current = items.findIndex((tab) => tab.id === this.active());
    let next: number;
    switch (event.key) {
      case "ArrowRight":
        next = (current + 1) % items.length;
        break;
      case "ArrowLeft":
        next = (current - 1 + items.length) % items.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      default:
        return;
    }
    const target = items[next];
    if (target === undefined) {
      return;
    }
    event.preventDefault();
    this.selected.emit(target.id);
    this.buttons()[next]?.nativeElement.focus();
  }
}
