import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, Directive, ElementRef, Injectable, afterRenderEffect, computed, effect, inject, signal, viewChild } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideChevronLeft, lucideChevronRight, lucideExternalLink, lucideX } from "@ng-icons/lucide";
import { t } from "../i18n/i18n";

/** One image in the full-screen viewer. */
export interface ViewerImage {
  readonly src: string;
  readonly name: string;
}

/** Marks a link to an image as part of the surrounding gallery; the value is the image's name. */
export const VIEWER_ATTRIBUTE = "data-viewer-image";

/** Smallest horizontal finger movement (px) that counts as a swipe. */
const SWIPE_MIN_PX = 50;

/** Next index when stepping by `delta`; stays at the first or last image instead of wrapping around. */
export function stepIndex(index: number, delta: number, length: number): number {
  if (length <= 0) {
    return 0;
  }
  return Math.min(length - 1, Math.max(0, index + delta));
}

/**
 * Direction of a swipe from the finger movement: 1 = to the next image (finger moves left), -1 = to the previous one,
 * 0 = no swipe (too short, or mostly vertical).
 */
export function swipeStep(dx: number, dy: number): -1 | 0 | 1 {
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) <= Math.abs(dy)) {
    return 0;
  }
  return dx < 0 ? 1 : -1;
}

/** Whether a click should open the viewer; with a modifier key or another button the browser follows the link itself. */
export function isPlainClick(event: MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

/** Which images are open in the viewer, app-wide (one viewer at a time). */
@Injectable({ providedIn: "root" })
export class ImageViewerState {
  private readonly state = signal<{ readonly images: readonly ViewerImage[]; readonly index: number } | null>(null);

  readonly images = computed(() => this.state()?.images ?? []);
  readonly index = computed(() => this.state()?.index ?? 0);
  readonly isOpen = computed(() => this.state() !== null);
  readonly current = computed<ViewerImage | null>(() => this.images()[this.index()] ?? null);

  open(images: readonly ViewerImage[], index: number): void {
    if (images.length === 0) {
      return;
    }
    this.state.set({ images, index: stepIndex(index, 0, images.length) });
  }

  close(): void {
    this.state.set(null);
  }

  step(delta: number): void {
    const state = this.state();
    if (state !== null) {
      this.state.set({ images: state.images, index: stepIndex(state.index, delta, state.images.length) });
    }
  }
}

/**
 * Gallery: a click on a link marked with `data-viewer-image` inside this element opens the full-screen viewer with all
 * marked images of the element, in page order, so the others can be browsed with next/previous. A click with a
 * modifier key (or the middle button) keeps the browser's normal behaviour (open in a new tab).
 */
@Directive({
  selector: "[orcaImageGallery]",
  host: { "(click)": "onClick($event)" },
})
export class ImageGallery {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly viewer = inject(ImageViewerState);

  protected onClick(event: MouseEvent): void {
    if (!isPlainClick(event)) {
      return;
    }
    const target = event.target;
    const link = target instanceof Element ? target.closest<HTMLAnchorElement>(`a[${VIEWER_ATTRIBUTE}]`) : null;
    if (link === null || !this.host.nativeElement.contains(link)) {
      return;
    }
    const links = Array.from(this.host.nativeElement.querySelectorAll<HTMLAnchorElement>(`a[${VIEWER_ATTRIBUTE}]`));
    const images = links.map((item) => ({ src: item.getAttribute("href") ?? "", name: item.getAttribute(VIEWER_ATTRIBUTE) ?? "" }));
    event.preventDefault();
    this.viewer.open(images, Math.max(0, links.indexOf(link)));
  }
}

/** Full-screen image viewer: arrows, ← → keys and swiping browse, Escape or a click beside the image closes it. */
@Component({
  selector: "orca-image-viewer",
  imports: [NgIcon],
  providers: [provideIcons({ lucideChevronLeft, lucideChevronRight, lucideExternalLink, lucideX })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (viewer.current(); as image) {
      <div
        #frame
        class="viewer"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="t('ui.imageViewer.label')"
        tabindex="-1"
        (click)="onBackdrop($event)"
        (keydown)="onKeydown($event)"
        (pointerdown)="onPointerDown($event)"
        (pointerup)="onPointerUp($event)"
        (pointercancel)="pointerStart = null"
        data-testid="image-viewer"
      >
        <header class="bar">
          <span class="counter" data-testid="image-viewer-counter">{{ t("ui.imageViewer.counter", { index: viewer.index() + 1, count: viewer.images().length }) }}</span>
          <span class="name" [title]="image.name">{{ image.name }}</span>
          <a class="icon-btn" [href]="image.src" target="_blank" rel="noopener" [attr.aria-label]="t('ui.imageViewer.openTab')" [title]="t('ui.imageViewer.openTab')">
            <ng-icon name="lucideExternalLink" size="1.125rem" aria-hidden="true" />
          </a>
          <button type="button" class="icon-btn" (click)="viewer.close()" [attr.aria-label]="t('common.close')" [title]="t('common.close')" data-testid="image-viewer-close">
            <ng-icon name="lucideX" size="1.25rem" aria-hidden="true" />
          </button>
        </header>
        <div class="stage">
          <img [src]="image.src" [alt]="image.name" draggable="false" data-testid="image-viewer-image" />
        </div>
        @if (viewer.images().length > 1) {
          <button
            type="button"
            class="nav prev"
            [disabled]="viewer.index() === 0"
            (click)="viewer.step(-1)"
            [attr.aria-label]="t('ui.imageViewer.previous')"
            [title]="t('ui.imageViewer.previous')"
            data-testid="image-viewer-prev"
          >
            <ng-icon name="lucideChevronLeft" size="1.75rem" aria-hidden="true" />
          </button>
          <button
            type="button"
            class="nav next"
            [disabled]="viewer.index() === viewer.images().length - 1"
            (click)="viewer.step(1)"
            [attr.aria-label]="t('ui.imageViewer.next')"
            [title]="t('ui.imageViewer.next')"
            data-testid="image-viewer-next"
          >
            <ng-icon name="lucideChevronRight" size="1.75rem" aria-hidden="true" />
          </button>
        }
      </div>
    }
  `,
  styles: `
    .viewer {
      position: fixed;
      inset: 0;
      z-index: 80;
      display: grid;
      grid-template-rows: auto 1fr;
      background: rgb(0 0 0 / 0.95);
      color: #fff;
      outline: none;
      touch-action: pinch-zoom;
    }
    .bar {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 0.5rem 0.75rem;
      padding-top: max(0.5rem, env(safe-area-inset-top));
      font-size: 0.875rem;
    }
    .counter {
      font-variant-numeric: tabular-nums;
      opacity: 0.8;
      white-space: nowrap;
    }
    .name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .icon-btn {
      display: inline-grid;
      place-items: center;
      inline-size: 2.25rem;
      block-size: 2.25rem;
      border: 0;
      border-radius: 999px;
      background: transparent;
      color: inherit;
      cursor: pointer;
    }
    .icon-btn:hover,
    .icon-btn:focus-visible {
      background: rgb(255 255 255 / 0.15);
    }
    .stage {
      min-block-size: 0;
      overflow: hidden;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 0 4.5rem 1rem;
    }
    .stage img {
      max-inline-size: 100%;
      max-block-size: 100%;
      min-inline-size: 0;
      object-fit: contain;
      user-select: none;
    }
    .nav {
      position: absolute;
      inset-block-start: 50%;
      translate: 0 -50%;
      display: grid;
      place-items: center;
      inline-size: 3rem;
      block-size: 3rem;
      border: 0;
      border-radius: 999px;
      background: rgb(255 255 255 / 0.14);
      color: #fff;
      cursor: pointer;
    }
    .nav:hover:not(:disabled),
    .nav:focus-visible {
      background: rgb(255 255 255 / 0.28);
    }
    .nav:disabled {
      opacity: 0.25;
      cursor: default;
    }
    .prev {
      inset-inline-start: 0.75rem;
    }
    .next {
      inset-inline-end: 0.75rem;
    }
    @media (max-width: 640px) {
      .stage {
        padding: 0 0.5rem 0.75rem;
      }
      .nav {
        inline-size: 2.5rem;
        block-size: 2.5rem;
        background: rgb(255 255 255 / 0.1);
      }
      .prev {
        inset-inline-start: 0.25rem;
      }
      .next {
        inset-inline-end: 0.25rem;
      }
    }
  `,
})
export class ImageViewer {
  protected readonly viewer = inject(ImageViewerState);
  protected readonly t = t;
  private readonly document = inject(DOCUMENT);
  private readonly frame = viewChild<ElementRef<HTMLElement>>("frame");
  /** Where the finger (or mouse) went down, for swiping. */
  protected pointerStart: { readonly x: number; readonly y: number } | null = null;
  /** Element that had focus before opening; gets it back after closing. */
  private returnFocus: HTMLElement | null = null;

  /** Set by a swipe so the click that may follow it does not close the viewer. */
  private swiped = false;

  constructor() {
    // Load the images before and after the current one in advance, so stepping is instant.
    effect(() => {
      const images = this.viewer.images();
      const index = this.viewer.index();
      for (const neighbour of [images[index - 1], images[index + 1]]) {
        if (neighbour !== undefined) {
          new Image().src = neighbour.src;
        }
      }
    });
    afterRenderEffect(() => {
      const frame = this.frame();
      if (frame !== undefined) {
        if (this.returnFocus === null) {
          const active = this.document.activeElement;
          this.returnFocus = active instanceof HTMLElement ? active : null;
          this.document.body.style.overflow = "hidden";
          frame.nativeElement.focus();
        }
      } else if (this.returnFocus !== null || this.document.body.style.overflow === "hidden") {
        this.document.body.style.overflow = "";
        this.returnFocus?.focus();
        this.returnFocus = null;
      }
    });
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (!this.viewer.isOpen()) {
      return;
    }
    if (event.key === "Escape") {
      this.viewer.close();
    } else if (event.key === "ArrowLeft") {
      this.viewer.step(-1);
    } else if (event.key === "ArrowRight") {
      this.viewer.step(1);
    } else if (event.key === "Home") {
      this.viewer.step(-this.viewer.images().length);
    } else if (event.key === "End") {
      this.viewer.step(this.viewer.images().length);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  /** A click on the dark area beside the image closes the viewer. */
  protected onBackdrop(event: MouseEvent): void {
    if (this.swiped) {
      this.swiped = false;
      return;
    }
    const target = event.target;
    if (target instanceof HTMLElement && (target.classList.contains("stage") || target.classList.contains("viewer"))) {
      this.viewer.close();
    }
  }

  protected onPointerDown(event: PointerEvent): void {
    this.swiped = false;
    this.pointerStart = event.pointerType === "mouse" ? null : { x: event.clientX, y: event.clientY };
  }

  protected onPointerUp(event: PointerEvent): void {
    const start = this.pointerStart;
    this.pointerStart = null;
    if (start === null || !event.isPrimary) {
      return;
    }
    const step = swipeStep(event.clientX - start.x, event.clientY - start.y);
    if (step !== 0) {
      this.swiped = true;
      this.viewer.step(step);
    }
  }
}
