import { ChangeDetectionStrategy, Component, ElementRef, inject, input, output } from "@angular/core";
import { t } from "../i18n/i18n";

/**
 * Drag handle on the left edge of a side panel. The panel must have `position: relative`. Dragging left makes it
 * wider, arrow keys change it in 16 px steps, double-click resets the width. On mobile the handle is hidden.
 */
@Component({
  selector: "orca-resize-handle",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: "separator",
    "aria-orientation": "vertical",
    tabindex: "0",
    "[attr.aria-label]": "label() ?? t('ui.resizeHandle.label')",
    "[attr.aria-valuenow]": "width()",
    "[attr.aria-valuemin]": "min()",
    "[attr.aria-valuemax]": "max()",
    "[attr.title]": "t('ui.resizeHandle.title')",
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

  protected readonly t = t;
  /** Accessible name; defaults to the generic «Resize». */
  readonly label = input<string>();
  readonly width = input.required<number>();
  readonly min = input.required<number>();
  readonly max = input.required<number>();
  /** New width in pixels, not yet limited to the bounds. */
  readonly widthChange = output<number>();
  /** Dragging or keyboard input has ended: save now. */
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
