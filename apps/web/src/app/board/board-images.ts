import { signal } from "@angular/core";
import { type BoardBounds, type BoardElementData, elementBounds } from "@orca/protocol";
import { intersects } from "./board-geometry";
import type { Viewport } from "./board-ui";

/** Widths of the previews the server scales to (`?w=`); larger images on screen load the original. */
export const PREVIEW_WIDTHS: readonly number[] = [256, 512, 1024, 1600];
/** Images narrower than this on screen show only a placeholder and load nothing. */
export const MIN_IMAGE_PIXELS = 12;
/** Images loading at the same time; the rest wait their turn. */
export const MAX_PARALLEL_IMAGES = 4;

/** Preview width for an image drawn `screenWidth` pixels wide; `undefined` = the original. */
export function previewWidth(screenWidth: number, pixelRatio: number): number | undefined {
  const needed = screenWidth * Math.max(1, pixelRatio);
  return PREVIEW_WIDTHS.find((width) => width >= needed);
}

/** URL of an image in the size it needs on screen. */
export function sizedUrl(base: string, width: number | undefined): string {
  return width === undefined ? base : `${base}?w=${String(width)}`;
}

/** The visible part of the board in world coordinates, plus `margin` (share of the view) on every side. */
export function visibleArea(viewport: Viewport, width: number, height: number, margin: number): BoardBounds {
  const w = width / viewport.zoom;
  const h = height / viewport.zoom;
  return { x: viewport.x - w * margin, y: viewport.y - h * margin, w: w * (1 + 2 * margin), h: h * (1 + 2 * margin) };
}

const boundsCache = new WeakMap<BoardElementData, BoardBounds>();

/** Bounds of an element, cached per content (strokes walk all their points). */
export function cachedBounds(data: BoardElementData): BoardBounds {
  const cached = boundsCache.get(data);
  if (cached !== undefined) {
    return cached;
  }
  const box = elementBounds(data);
  boundsCache.set(data, box);
  return box;
}

/** Is the element (partly) in the area? */
export function inArea(data: BoardElementData, area: BoardBounds): boolean {
  return intersects(cachedBounds(data), area);
}

/** Loads one image; resolves when it is ready to draw, rejects on errors. */
export type ImageFetch = (url: string) => Promise<void>;

/** Loads an image through the browser cache, so the `<image>` that shows it next draws at once. */
export const browserFetch: ImageFetch = (url) =>
  new Promise<void>((resolve, reject) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      resolve();
    };
    image.onerror = () => {
      reject(new Error(`image ${url} failed`));
    };
    image.src = url;
  });

/**
 * Loads board images a few at a time and only those still wanted: the canvas reports the images in view after every
 * change of the view ({@link want}); images that left the view before their turn are not loaded.
 */
export class BoardImageLoader {
  /** URLs that are loaded (or failed, `false`). */
  readonly state = signal<ReadonlyMap<string, boolean>>(new Map());
  private wanted: readonly string[] = [];
  private readonly running = new Set<string>();

  constructor(
    private readonly fetch: ImageFetch = browserFetch,
    private readonly parallel = MAX_PARALLEL_IMAGES,
  ) {}

  /** The images to show now, most important first; replaces the previous list. */
  want(urls: readonly string[]): void {
    this.wanted = urls;
    this.pump();
  }

  loaded(url: string): boolean {
    return this.state().get(url) === true;
  }

  failed(url: string): boolean {
    return this.state().get(url) === false;
  }

  private pump(): void {
    const state = this.state();
    for (const url of this.wanted) {
      if (this.running.size >= this.parallel) {
        return;
      }
      if (state.has(url) || this.running.has(url)) {
        continue;
      }
      this.running.add(url);
      this.fetch(url).then(
        () => {
          this.finish(url, true);
        },
        () => {
          this.finish(url, false);
        },
      );
    }
  }

  private finish(url: string, ok: boolean): void {
    this.running.delete(url);
    this.state.update((state) => new Map(state).set(url, ok));
    this.pump();
  }
}
