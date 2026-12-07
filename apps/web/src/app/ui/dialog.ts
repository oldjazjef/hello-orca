import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, inject, input, output } from "@angular/core";

let nextDialogId = 0;

/**
 * Modaler Dialog: Titel, Inhalt, Escape und Klick auf den Hintergrund schliessen. Der Fokus geht beim Öffnen auf das
 * erste Eingabefeld und wird in der Tab-Reihenfolge im Dialog gehalten. Wird mit `@if` ein- und ausgeblendet.
 */
@Component({
  selector: "orca-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "(keydown)": "onKeydown($event)" },
  template: `
    <div class="backdrop" (click)="closed.emit()" aria-hidden="true"></div>
    <div class="dialog" [class.dialog--wide]="wide()" role="dialog" aria-modal="true" [attr.aria-labelledby]="titleId">
      <h2 [id]="titleId">{{ heading() }}</h2>
      <ng-content />
    </div>
  `,
  styles: `
    :host {
      position: fixed;
      inset: 0;
      z-index: 60;
      display: grid;
      place-items: center;
      padding: var(--stack-gap);
    }
    .backdrop {
      position: absolute;
      inset: 0;
      background: var(--overlay);
    }
    .dialog {
      position: relative;
      inline-size: min(100%, 28rem);
      max-block-size: 100%;
      overflow-y: auto;
      display: grid;
      gap: var(--stack-gap);
      padding: calc(var(--spacing) * 6);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--popover);
      color: var(--popover-foreground);
      box-shadow: var(--shadow-lg);
    }
    .dialog--wide {
      inline-size: min(100%, 44rem);
    }
  `,
})
export class Dialog {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly heading = input.required<string>();
  /** Breiter Dialog für Formulare mit mehreren Spalten. */
  readonly wide = input(false);
  readonly closed = output();
  protected readonly titleId = `dialog-title-${String(nextDialogId++)}`;

  constructor() {
    afterNextRender(() => {
      const target = this.host.nativeElement.querySelector<HTMLElement>("input, textarea, select, button");
      target?.focus();
    });
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === "Escape") {
      event.stopPropagation();
      this.closed.emit();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    const focusable = Array.from(
      this.host.nativeElement.querySelectorAll<HTMLElement>("input:not(:disabled), textarea, select, button:not(:disabled), a[href]"),
    );
    const first = focusable[0];
    const last = focusable.at(-1);
    const active = this.host.nativeElement.ownerDocument.activeElement;
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first?.focus();
    }
  }
}
