import { ChangeDetectionStrategy, Component, ElementRef, inject, input, output } from "@angular/core";

/**
 * Ziehgriff am linken Rand eines Seitenbereichs. Der Bereich muss `position: relative` haben. Ziehen nach links macht ihn
 * breiter, Pfeiltasten ändern in 16-px-Schritten, Doppelklick setzt die Breite zurück. Auf Mobil ist der Griff ausgeblendet.
 */
@Component({
  selector: "orca-resize-handle",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: "separator",
    "aria-orientation": "vertical",
    tabindex: "0",
    "[attr.aria-label]": "label()",
    "[attr.aria-valuenow]": "width()",
    "[attr.aria-valuemin]": "min()",
    "[attr.aria-valuemax]": "max()",
    title: "Zum Ändern der Breite ziehen, Doppelklick setzt zurück",
    "(pointerdown)": "start($event)",
    "(pointermove)": "move($event)",
    "(pointerup)": "end($event)",
    "(pointercancel)": "end($event)",
    "(dblclick)": "resetWidth.emit()",
    "(keydown)": "key($event)",
    "[class.dragging]": "dragging",
  },
  template: ``,
  styles: `
    :host {
      position: absolute;
      inset-block: 0;
      inset-inline-start: -0.25rem;
      inline-size: 0.5rem;
      z-index: 5;
      cursor: col-resize;
      touch-action: none;
    }
    :host::after {
      content: "";
      position: absolute;
      inset-block: 0;
      inset-inline: 0.1875rem;
      background: transparent;
      transition: background 0.15s;
    }
    :host(:hover)::after,
    :host(:focus-visible)::after,
    :host(.dragging)::after {
      background: var(--primary, #1572a1);
    }
    @media (max-width: 48rem) {
      :host {
        display: none;
      }
    }
  `,
})
export class ResizeHandle {
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly label = input("Breite ändern");
  readonly width = input.required<number>();
  readonly min = input.required<number>();
  readonly max = input.required<number>();
  /** Neue Breite in Pixeln, noch nicht auf die Grenzen beschränkt. */
  readonly widthChange = output<number>();
  /** Ziehen oder Tastatur sind beendet: jetzt speichern. */
  readonly commit = output();
  readonly resetWidth = output();

  protected dragging = false;
  private startX = 0;
  private startWidth = 0;

  protected start(event: PointerEvent): void {
    if (event.button !== 0) {
      return;
    }
    this.dragging = true;
    this.startX = event.clientX;
    this.startWidth = this.width();
    this.el.nativeElement.setPointerCapture(event.pointerId);
    event.preventDefault();
  }

  protected move(event: PointerEvent): void {
    if (this.dragging) {
      this.widthChange.emit(this.startWidth + (this.startX - event.clientX));
    }
  }

  protected end(event: PointerEvent): void {
    if (!this.dragging) {
      return;
    }
    this.dragging = false;
    this.el.nativeElement.releasePointerCapture(event.pointerId);
    this.commit.emit();
  }

  protected key(event: KeyboardEvent): void {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === "ArrowLeft") {
      this.widthChange.emit(this.width() + step);
    } else if (event.key === "ArrowRight") {
      this.widthChange.emit(this.width() - step);
    } else if (event.key === "Home") {
      this.widthChange.emit(this.min());
    } else if (event.key === "End") {
      this.widthChange.emit(this.max());
    } else {
      return;
    }
    event.preventDefault();
    this.commit.emit();
  }
}
