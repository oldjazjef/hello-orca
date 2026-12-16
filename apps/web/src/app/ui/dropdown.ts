import { afterNextRender, ChangeDetectionStrategy, Component, ElementRef, HostListener, inject, Injector, input, signal } from "@angular/core";

/**
 * Aufklappmenü: der Auslöser kommt per `<… trigger>` hinein, die Einträge (`role="menuitem"` oder
 * `menuitemradio`) als normaler Inhalt. Pfeiltasten bewegen den Fokus, Escape schliesst und gibt den Fokus zurück,
 * ein Klick auf einen Eintrag oder ausserhalb schliesst ebenfalls.
 */
@Component({
  selector: "orca-dropdown",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button
      #trigger
      type="button"
      class="trigger"
      aria-haspopup="menu"
      [attr.aria-expanded]="open()"
      [attr.aria-label]="label()"
      [attr.data-testid]="testId()"
      (click)="toggle()"
      (keydown)="onTriggerKeydown($event)"
    >
      <ng-content select="[trigger]" />
    </button>
    @if (open()) {
      <div class="panel" [class.panel--up]="direction() === 'up'" [class.panel--end]="align() === 'end'" role="menu" tabindex="-1" [attr.aria-label]="label()" (click)="onPanelClick($event)" (keydown)="onPanelKeydown($event)">
        <ng-content />
      </div>
    }
  `,
  styles: `
    :host {
      position: relative;
      display: block;
    }
    .trigger {
      all: unset;
      box-sizing: border-box;
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2.5);
      inline-size: 100%;
      min-block-size: var(--size-target);
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2);
      border-radius: var(--control-radius);
      cursor: pointer;
      color: inherit;
    }
    .trigger:hover {
      background: var(--sidebar-hover);
    }
    .trigger:focus-visible {
      outline: var(--focus-width) solid var(--sidebar-ring);
      outline-offset: calc(var(--focus-width) * -1);
    }
    .panel {
      position: absolute;
      z-index: 40;
      inset-inline: 0;
      inset-block-start: calc(100% + var(--spacing));
      min-inline-size: 14rem;
      display: grid;
      gap: calc(var(--spacing) * 0.5);
      padding: calc(var(--spacing) * 1.5);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--popover);
      color: var(--popover-foreground);
      box-shadow: var(--shadow-lg);
    }
    .panel--end {
      inset-inline: auto 0;
    }
    .panel--up {
      inset-block-start: auto;
      inset-block-end: calc(100% + var(--spacing));
    }
  `,
})
export class Dropdown {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly label = input.required<string>();
  readonly direction = input<"down" | "up">("down");
  /** Ausrichtung des Menüs: bündig links (Standard) oder rechts am Auslöser, z. B. für «⋮»-Knöpfe am Zeilenende. */
  readonly align = input<"start" | "end">("start");
  readonly testId = input<string | null>(null);
  protected readonly open = signal(false);

  protected toggle(): void {
    this.open.update((value) => !value);
    if (this.open()) {
      this.focusItem(0);
    }
  }

  @HostListener("document:click", ["$event"])
  protected onDocumentClick(event: MouseEvent): void {
    if (this.open() && event.target instanceof Node && !this.host.nativeElement.contains(event.target)) {
      this.open.set(false);
    }
  }

  protected onPanelClick(event: MouseEvent): void {
    if (event.target instanceof Element && event.target.closest("[role^=menuitem]") !== null) {
      this.close(false);
    }
  }

  protected onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      this.open.set(true);
      this.focusItem(event.key === "ArrowDown" ? 0 : -1);
    }
  }

  protected onPanelKeydown(event: KeyboardEvent): void {
    const items = this.items();
    const active = this.host.nativeElement.ownerDocument.activeElement;
    const current = active instanceof HTMLElement ? items.indexOf(active) : -1;
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        this.close(true);
        break;
      case "ArrowDown":
        event.preventDefault();
        this.focusItem((current + 1) % items.length);
        break;
      case "ArrowUp":
        event.preventDefault();
        this.focusItem((current - 1 + items.length) % items.length);
        break;
      case "Home":
        event.preventDefault();
        this.focusItem(0);
        break;
      case "End":
        event.preventDefault();
        this.focusItem(-1);
        break;
      case "Tab":
        this.close(false);
        break;
      default:
    }
  }

  private items(): HTMLElement[] {
    return Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>("[role^=menuitem]"));
  }

  /** Fokussiert den Eintrag `index` (negativ: vom Ende her), sobald das Menü gerendert ist. */
  private focusItem(index: number): void {
    afterNextRender(
      () => {
        this.items().at(index)?.focus();
      },
      { injector: this.injector },
    );
  }

  private close(restoreFocus: boolean): void {
    this.open.set(false);
    if (restoreFocus) {
      this.host.nativeElement.querySelector<HTMLElement>(".trigger")?.focus();
    }
  }
}
