import { ChangeDetectionStrategy, Component, ElementRef, input, output, viewChildren } from "@angular/core";

/** Ein Reiter der Projektseite. `id` steht in der URL (`?tab=…`) und in den IDs von Reiter und Tafel. */
export interface ProjectTabItem {
  readonly id: string;
  readonly label: string;
}

/**
 * Reiterleiste der Projektseite (WAI-ARIA-Tabs): Pfeiltasten wechseln den Reiter, Pos1 und Ende springen an den
 * Anfang und das Ende. Nur der aktive Reiter ist in der Tab-Reihenfolge; die Auswahl selbst macht die Seite.
 */
@Component({
  selector: "orca-project-tabs",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tablist" role="tablist" aria-label="Projektbereiche">
      @for (tab of tabs(); track tab.id) {
        <button
          #tabButton
          type="button"
          role="tab"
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
      gap: 0.25rem;
      border-bottom: 1px solid #d0d7de;
      margin: 1rem 0 0;
    }
    [role="tab"] {
      margin-bottom: -1px;
      border: 1px solid transparent;
      border-bottom: 0;
      border-radius: 6px 6px 0 0;
      background: transparent;
      color: #57606a;
    }
    [role="tab"].active {
      background: #fff;
      border-color: #d0d7de;
      color: #1b1f24;
      font-weight: 600;
    }
  `,
})
export class ProjectTabs {
  readonly tabs = input.required<readonly ProjectTabItem[]>();
  readonly active = input.required<string>();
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
