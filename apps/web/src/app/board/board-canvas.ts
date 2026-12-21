import { afterNextRender, ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, Injector, input, output, signal, viewChild } from "@angular/core";
import {
  BOARD_PIN_SIZE,
  boardAuthorLabel,
  type BoardBounds,
  type BoardElement,
  type BoardElementData,
  type BoardPatch,
  type BoardPoint,
  elementBounds,
  estimateTextSize,
  unionBounds,
} from "@orca/protocol";
import { Router } from "@angular/router";
import { type KnowledgeKind } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { kindLabel } from "../knowledge/knowledge-labels";
import { BoardComment } from "./board-comment";
import { BoardKnowledgeActions } from "./board-knowledge-actions";
import { BoardImageLoader, inArea, MIN_IMAGE_PIXELS, previewWidth, sizedUrl, visibleArea } from "./board-images";
import { displayColor, hits, intersects, moved, pathOf, type Point, rectFrom, shapeRect, toScreen, toWorld, topmostAt, zoomAt } from "./board-geometry";
import { BoardStore } from "./board-store";
import { BoardUi, clampZoom, TOOL_KEYS } from "./board-ui";

/** Ongoing gesture with the mouse, pen or finger. */
type Gesture =
  | { readonly kind: "pan"; readonly startScreen: Point; readonly startViewport: { x: number; y: number } }
  | { readonly kind: "draw"; readonly origin: Point; readonly points: BoardPoint[] }
  | { readonly kind: "shape"; readonly origin: Point; current: Point }
  | { readonly kind: "erase"; readonly ids: Set<string> }
  | { readonly kind: "move"; readonly origin: Point; readonly ids: readonly string[]; dx: number; dy: number }
  | { readonly kind: "resize"; readonly id: string; readonly origin: Point; readonly start: BoardElementData }
  | { readonly kind: "marquee"; readonly origin: Point; current: Point; readonly additive: boolean };

/** Text being edited (new text, new note or existing element). */
interface Editing {
  readonly id: string | null;
  readonly kind: "text" | "note";
  readonly x: number;
  readonly y: number;
  readonly w: number | null;
  readonly h: number | null;
  readonly fontSize: number;
  readonly color: string;
  readonly text: string;
}

const NOTE_SIZE = 200;
const TEXT_SIZE = 24;
const NOTE_FONT_SIZE = 18;

/**
 * Drawing surface of the board (SVG): draws elements and handles tools, selection, moving, resizing, zoom and
 * panning the view. Texts and notes are edited in a text field over the surface, comments are shown as pins
 * over the surface (the same size at every zoom level).
 */
@Component({
  selector: "orca-board-canvas",
  imports: [BoardComment, BoardKnowledgeActions],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "board-canvas" },
  template: `
    @let vp = ui.viewport();
    <div
      #surface
      class="surface"
      tabindex="0"
      role="application"
      [attr.aria-label]="t('board.canvas.label')"
      data-testid="board-surface"
      [attr.data-tool]="activeTool()"
      (pointerdown)="onPointerDown($event)"
      (pointermove)="onPointerMove($event)"
      (pointerup)="onPointerUp()"
      (pointercancel)="onPointerUp()"
      (wheel)="onWheel($event)"
      (dblclick)="onDoubleClick($event)"
      (keydown)="onKeyDown($event)"
      (keyup)="onKeyUp($event)"
      (dragover)="$event.preventDefault()"
      (drop)="onDrop($event)"
    >
      <svg class="svg" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <pattern id="board-grid" [attr.width]="24 * vp.zoom" [attr.height]="24 * vp.zoom" patternUnits="userSpaceOnUse" [attr.x]="-vp.x * vp.zoom" [attr.y]="-vp.y * vp.zoom">
            <circle [attr.cx]="Math.min(vp.zoom, 2)" [attr.cy]="Math.min(vp.zoom, 2)" [attr.r]="Math.max(0.6, Math.min(vp.zoom, 2))" class="grid-dot" />
          </pattern>
        </defs>
        @if (vp.zoom >= 0.35) {
          <rect width="100%" height="100%" fill="url(#board-grid)" />
        }
        <g [attr.transform]="'scale(' + vp.zoom + ') translate(' + -vp.x + ',' + -vp.y + ')'">
          @for (element of rendered(); track element.id) {
            @let data = element.data;
            @switch (data.kind) {
              @case ("stroke") {
                <path [attr.d]="pathOf(data)" [style.fill]="displayColor(data.color)" [attr.data-kind]="'stroke'" />
              }
              @case ("shape") {
                @if (data.shape === "rect") {
                  @let r = shapeRect(data);
                  <rect [attr.x]="r.x" [attr.y]="r.y" [attr.width]="r.w" [attr.height]="r.h" rx="6" [style.stroke]="displayColor(data.color)" [style.fill]="data.fill ?? 'none'" [attr.stroke-width]="data.size" />
                } @else if (data.shape === "ellipse") {
                  @let r = shapeRect(data);
                  <ellipse [attr.cx]="r.x + r.w / 2" [attr.cy]="r.y + r.h / 2" [attr.rx]="r.w / 2" [attr.ry]="r.h / 2" [style.stroke]="displayColor(data.color)" [style.fill]="data.fill ?? 'none'" [attr.stroke-width]="data.size" />
                } @else {
                  <path [attr.d]="pathOf(data)" [style.stroke]="displayColor(data.color)" fill="none" [attr.stroke-width]="data.size" stroke-linecap="round" stroke-linejoin="round" />
                }
              }
              @case ("text") {
                @if (editing()?.id !== element.id) {
                  @let size = textSize(data);
                  <foreignObject [attr.x]="data.x" [attr.y]="data.y" [attr.width]="size.w" [attr.height]="size.h" class="fo">
                    <div class="text" [class.wrap]="data.w !== null" [style.font-size.px]="data.fontSize" [style.color]="displayColor(data.color)">{{ data.text }}</div>
                  </foreignObject>
                }
              }
              @case ("note") {
                <foreignObject [attr.x]="data.x" [attr.y]="data.y" [attr.width]="data.w" [attr.height]="data.h" class="fo">
                  <div class="note" [style.background]="data.color" data-testid="board-note" [textContent]="editing()?.id === element.id ? '' : data.text"></div>
                </foreignObject>
              }
              @case ("knowledge") {
                <foreignObject [attr.x]="data.x" [attr.y]="data.y" [attr.width]="data.w" [attr.height]="data.h" class="fo">
                  <div class="kcard" [attr.data-kind]="data.entryKind" data-testid="board-knowledge-card">
                    <span class="kbadge">{{ knowledgeKind(data.entryKind) }}</span>
                    <span class="ktitle">{{ data.title }}</span>
                  </div>
                </foreignObject>
              }
              @case ("image") {
                @let src = imageSources().get(element.id);
                @if (src !== undefined) {
                  <image [attr.href]="src" [attr.x]="data.x" [attr.y]="data.y" [attr.width]="data.w" [attr.height]="data.h" preserveAspectRatio="none" data-testid="board-image-el" />
                } @else {
                  <rect class="image-placeholder" [attr.x]="data.x" [attr.y]="data.y" [attr.width]="data.w" [attr.height]="data.h" data-testid="board-image-placeholder" />
                }
              }
            }
          }

          @if (draft(); as d) {
            @switch (d.kind) {
              @case ("stroke") {
                <path [attr.d]="pathOf(d)" [style.fill]="displayColor(d.color)" />
              }
              @case ("shape") {
                @if (d.shape === "rect") {
                  @let r = shapeRect(d);
                  <rect [attr.x]="r.x" [attr.y]="r.y" [attr.width]="r.w" [attr.height]="r.h" rx="6" [style.stroke]="displayColor(d.color)" fill="none" [attr.stroke-width]="d.size" />
                } @else if (d.shape === "ellipse") {
                  @let r = shapeRect(d);
                  <ellipse [attr.cx]="r.x + r.w / 2" [attr.cy]="r.y + r.h / 2" [attr.rx]="r.w / 2" [attr.ry]="r.h / 2" [style.stroke]="displayColor(d.color)" fill="none" [attr.stroke-width]="d.size" />
                } @else {
                  <path [attr.d]="pathOf(d)" [style.stroke]="displayColor(d.color)" fill="none" [attr.stroke-width]="d.size" stroke-linecap="round" />
                }
              }
            }
          }

          @for (box of selectionBoxes(); track box.id) {
            <rect class="selection" [attr.x]="box.x - 4 / vp.zoom" [attr.y]="box.y - 4 / vp.zoom" [attr.width]="box.w + 8 / vp.zoom" [attr.height]="box.h + 8 / vp.zoom" [attr.stroke-width]="1.5 / vp.zoom" />
          }
          @if (handle(); as h) {
            <rect class="handle" [attr.x]="h.x - 5 / vp.zoom" [attr.y]="h.y - 5 / vp.zoom" [attr.width]="10 / vp.zoom" [attr.height]="10 / vp.zoom" [attr.stroke-width]="1.5 / vp.zoom" />
          }
          @if (marquee(); as m) {
            <rect class="marquee" [attr.x]="m.x" [attr.y]="m.y" [attr.width]="m.w" [attr.height]="m.h" [attr.stroke-width]="1 / vp.zoom" />
          }
        </g>
      </svg>

      @for (badge of agentBadges(); track badge.id) {
        <span class="agent-badge" [style.left.px]="badge.left" [style.top.px]="badge.top" [attr.title]="badge.title" data-testid="board-agent-badge">{{ badge.name }}</span>
      }
      @if (selectionActions(); as actions) {
        <orca-board-knowledge-actions [style.left.px]="actions.left" [style.top.px]="actions.top" [element]="actions.element" />
      }
      @if (selectionInfo(); as info) {
        <span class="selection-info" [style.left.px]="info.left" [style.top.px]="info.top" data-testid="board-selection-info">{{ info.text }}</span>
      }

      @for (pin of pins(); track pin.id) {
        <button
          type="button"
          class="pin"
          [class.resolved]="pin.resolved"
          [class.open]="ui.openComment() === pin.id"
          [class.selected]="ui.selection().has(pin.id)"
          [style.left.px]="pin.left"
          [style.top.px]="pin.top"
          [attr.aria-label]="t('board.canvas.commentPin', { text: pin.text })"
          data-testid="board-pin"
          (pointerdown)="onPinDown($event, pin.id)"
        >
          {{ pin.count }}
        </button>
      }

      @if (editing(); as e) {
        @let pos = toScreen(vp, e);
        <textarea
          #editor
          class="editor"
          [class.note-editor]="e.kind === 'note'"
          [style.left.px]="pos.x"
          [style.top.px]="pos.y"
          [style.width.px]="e.w === null ? null : e.w * vp.zoom"
          [style.height.px]="e.h === null ? null : e.h * vp.zoom"
          [style.font-size.px]="e.fontSize * vp.zoom"
          [style.color]="e.kind === 'note' ? null : displayColor(e.color)"
          [style.background]="e.kind === 'note' ? e.color : null"
          [value]="e.text"
          [attr.aria-label]="t('board.canvas.editText')"
          data-testid="board-editor"
          (pointerdown)="$event.stopPropagation()"
          (keydown)="onEditorKey($event, editor)"
          (blur)="commitEditing(editor.value)"
        ></textarea>
      }

      @if (newComment(); as point) {
        @let pos = toScreen(vp, point);
        <orca-board-comment [left]="pos.x" [top]="pos.y" (created)="createComment(point, $event)" (closed)="newComment.set(null)" />
      }
      @if (openCommentPin(); as pin) {
        <orca-board-comment [left]="pin.left + 14" [top]="pin.top" [elementId]="pin.id" (closed)="ui.openComment.set(null)" />
      }
    </div>
  `,
  styleUrl: "./board-canvas.css",
})
export class BoardCanvas {
  protected readonly t = t;
  protected readonly ui = inject(BoardUi);
  protected readonly store = inject(BoardStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly router = inject(Router);
  protected readonly Math = Math;
  protected readonly pathOf = pathOf;
  protected readonly shapeRect = shapeRect;
  protected readonly displayColor = displayColor;
  protected readonly toScreen = toScreen;

  /** URL of an image from the files area. */
  readonly imageUrl = input.required<(fileId: string) => string>();
  /** Upload images (pasted or dropped) at a world position. */
  readonly imagesDropped = output<{ files: readonly File[]; at: Point }>();

  private readonly surface = viewChild.required<ElementRef<HTMLDivElement>>("surface");
  private readonly editor = viewChild<ElementRef<HTMLTextAreaElement>>("editor");

  private gesture: Gesture | undefined;
  private spaceHeld = signal(false);
  /** Preview during a gesture: changed contents and hidden elements. */
  private readonly overrides = signal<ReadonlyMap<string, BoardElementData>>(new Map());
  private readonly hidden = signal<ReadonlySet<string>>(new Set());
  protected readonly draft = signal<BoardElementData | null>(null);
  protected readonly marquee = signal<BoardBounds | null>(null);
  protected readonly editing = signal<Editing | null>(null);
  protected readonly newComment = signal<Point | null>(null);

  protected readonly activeTool = computed(() => (this.spaceHeld() ? "hand" : this.ui.tool()));

  /** Size of the surface in pixels (follows resizing). */
  private readonly surfaceSize = signal<{ width: number; height: number }>({ width: 0, height: 0 });
  /** Loads the images in view a few at a time. */
  private readonly images = new BoardImageLoader();

  /**
   * Elements with preview (without comments, which are shown as pins), only those in view plus half a view around it:
   * large boards draw and load only what can be seen.
   */
  protected readonly rendered = computed<readonly BoardElement[]>(() => {
    const overrides = this.overrides();
    const hidden = this.hidden();
    const { width, height } = this.surfaceSize();
    const area = width > 0 && height > 0 ? visibleArea(this.ui.viewport(), width, height, 0.5) : undefined;
    const editingId = this.editing()?.id;
    return this.store.elements().flatMap((element) => {
      if (element.data.kind === "comment" || hidden.has(element.id)) {
        return [];
      }
      const data = overrides.get(element.id) ?? element.data;
      if (area !== undefined && element.id !== editingId && !inArea(data, area)) {
        return [];
      }
      return [data === element.data ? element : { ...element, data }];
    });
  });

  /** Images in view with the URL in the size they need on screen, the ones in the middle of the view first. */
  private readonly wantedImages = computed(() => {
    const vp = this.ui.viewport();
    const { width, height } = this.surfaceSize();
    if (width <= 0 || height <= 0) {
      return [];
    }
    const visible = visibleArea(vp, width, height, 0);
    // Only what is on screen (plus a thin edge) loads; the elements around it are drawn but wait with their images.
    const loadArea = visibleArea(vp, width, height, 0.1);
    const center = { x: visible.x + visible.w / 2, y: visible.y + visible.h / 2 };
    const ratio = typeof window === "undefined" ? 1 : window.devicePixelRatio;
    const url = this.imageUrl();
    const list: { id: string; fileId: string; url: string; distance: number }[] = [];
    for (const element of this.rendered()) {
      const data = element.data;
      if (data.kind !== "image" || data.w * vp.zoom < MIN_IMAGE_PIXELS || !inArea(data, loadArea)) {
        continue;
      }
      const distance = Math.hypot(data.x + data.w / 2 - center.x, data.y + data.h / 2 - center.y);
      list.push({ id: element.id, fileId: data.fileId, url: sizedUrl(url(data.fileId), previewWidth(data.w * vp.zoom, ratio)), distance });
    }
    return list.sort((a, b) => a.distance - b.distance);
  });

  /** The best loaded URL per image: the wanted size, otherwise any size of the same file already loaded (no flicker on zoom). */
  protected readonly imageSources = computed<ReadonlyMap<string, string>>(() => {
    const state = this.images.state();
    const loadedByFile = new Map<string, string>();
    for (const [url, ok] of state) {
      if (ok) {
        loadedByFile.set(url.split("?")[0] ?? url, url);
      }
    }
    const url = this.imageUrl();
    const wanted = new Map(this.wantedImages().map((image) => [image.id, image.url]));
    const sources = new Map<string, string>();
    for (const element of this.rendered()) {
      if (element.data.kind !== "image") {
        continue;
      }
      const want = wanted.get(element.id);
      const src = want !== undefined && state.get(want) === true ? want : loadedByFile.get(url(element.data.fileId));
      if (src !== undefined) {
        sources.set(element.id, src);
      }
    }
    return sources;
  });

  private readonly dataOf = (id: string): BoardElementData | undefined => this.overrides().get(id) ?? this.store.element(id)?.data;

  protected readonly selectionBoxes = computed(() =>
    [...this.ui.selection()].flatMap((id) => {
      const data = this.dataOf(id);
      return data === undefined || data.kind === "comment" ? [] : [{ id, ...elementBounds(data) }];
    }),
  );

  /** Handle for resizing (only for exactly one element that has a size). */
  protected readonly handle = computed<Point | null>(() => {
    const ids = [...this.ui.selection()];
    const only = ids.length === 1 && ids[0] !== undefined ? this.dataOf(ids[0]) : undefined;
    if (only === undefined || only.kind === "stroke" || only.kind === "comment") {
      return null;
    }
    if (only.kind === "shape" && (only.shape === "line" || only.shape === "arrow")) {
      return { x: only.x + only.w, y: only.y + only.h };
    }
    const box = elementBounds(only);
    return { x: box.x + box.w, y: box.y + box.h };
  });

  protected readonly pins = computed(() => {
    const vp = this.ui.viewport();
    const overrides = this.overrides();
    return this.store.elements().flatMap((element) => {
      const data = overrides.get(element.id) ?? element.data;
      if (data.kind !== "comment") {
        return [];
      }
      const pos = toScreen(vp, data);
      return [{ id: element.id, left: pos.x, top: pos.y - BOARD_PIN_SIZE, text: data.text, resolved: data.resolved, count: data.replies.length + 1 }];
    });
  });

  /** Small badge on elements an agent changed last (who did what). */
  protected readonly agentBadges = computed(() => {
    const vp = this.ui.viewport();
    return this.rendered().flatMap((element) => {
      const author = element.updatedBy;
      if (author.kind !== "agent" || this.ui.selection().has(element.id)) {
        return [];
      }
      const box = elementBounds(element.data);
      const pos = toScreen(vp, box);
      return [{ id: element.id, left: pos.x, top: pos.y - 20, name: author.name, title: t("board.canvas.lastChangedBy", { author: boardAuthorLabel(author) }) }];
    });
  });

  /** Authors of the selected element. */
  protected readonly selectionInfo = computed(() => {
    const ids = [...this.ui.selection()];
    const element = ids.length === 1 && ids[0] !== undefined ? this.store.element(ids[0]) : undefined;
    if (element === undefined || element.data.kind === "comment" || this.gesture !== undefined) {
      return undefined;
    }
    const data = this.dataOf(element.id) ?? element.data;
    const pos = toScreen(this.ui.viewport(), elementBounds(data));
    const created = boardAuthorLabel(element.createdBy);
    const updated = boardAuthorLabel(element.updatedBy);
    return { left: pos.x - 4, top: pos.y - 30, text: created === updated ? t("board.canvas.createdBy", { author: created }) : t("board.canvas.createdAndChangedBy", { created, updated }) };
  });

  /** Actions for a single selected note, text or knowledge card (save as knowledge, open the entry). */
  protected readonly selectionActions = computed(() => {
    const ids = [...this.ui.selection()];
    const element = ids.length === 1 && ids[0] !== undefined ? this.store.element(ids[0]) : undefined;
    if (element === undefined || this.gesture !== undefined || this.editing() !== null) {
      return undefined;
    }
    const kind = element.data.kind;
    if (kind !== "note" && kind !== "text" && kind !== "knowledge") {
      return undefined;
    }
    const data = this.dataOf(element.id) ?? element.data;
    const box = elementBounds(data);
    const pos = toScreen(this.ui.viewport(), { x: box.x, y: box.y + box.h });
    return { left: pos.x - 4, top: pos.y + 12, element };
  });

  protected knowledgeKind(kind: KnowledgeKind): string {
    return kindLabel(kind);
  }

  protected readonly openCommentPin = computed(() => {
    const id = this.ui.openComment();
    return id === null ? undefined : this.pins().find((pin) => pin.id === id);
  });

  constructor() {
    const onPaste = (event: ClipboardEvent): void => {
      this.onPaste(event);
    };
    document.addEventListener("paste", onPaste);
    this.destroyRef.onDestroy(() => {
      document.removeEventListener("paste", onPaste);
    });
    // Waits until the view rests briefly: images flown past while panning or zooming are not loaded.
    let wantTimer: ReturnType<typeof setTimeout> | undefined;
    effect(() => {
      const urls = this.wantedImages().map((image) => image.url);
      clearTimeout(wantTimer);
      wantTimer = setTimeout(() => {
        this.images.want(urls);
      }, 80);
    });
    this.destroyRef.onDestroy(() => {
      clearTimeout(wantTimer);
    });
    afterNextRender(() => {
      const surface = this.surface().nativeElement;
      const measure = (): void => {
        const rect = surface.getBoundingClientRect();
        this.surfaceSize.set({ width: rect.width, height: rect.height });
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(surface);
      this.destroyRef.onDestroy(() => {
        observer.disconnect();
      });
    });
  }

  protected textSize(data: Extract<BoardElementData, { kind: "text" }>): { w: number; h: number } {
    const size = estimateTextSize(data.text, data.fontSize, data.w);
    return { w: size.w + data.fontSize, h: size.h + data.fontSize * 0.5 };
  }

  /** Width and height of the surface in pixels. */
  size(): { width: number; height: number } {
    const rect = this.surface().nativeElement.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }

  /** World point at the center of the view. */
  center(): Point {
    const { width, height } = this.size();
    return toWorld(this.ui.viewport(), { x: width / 2, y: height / 2 });
  }

  focus(): void {
    this.surface().nativeElement.focus({ preventScroll: true });
  }

  private screenPoint(event: { clientX: number; clientY: number }): Point {
    const rect = this.surface().nativeElement.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private worldPoint(event: { clientX: number; clientY: number }): Point {
    return toWorld(this.ui.viewport(), this.screenPoint(event));
  }

  private tolerance(): number {
    return 6 / this.ui.viewport().zoom;
  }

  // ---------------------------------------------------------------- Pointer

  protected onPointerDown(event: PointerEvent): void {
    if (this.editing() !== null) {
      this.commitEditing(this.editor()?.nativeElement.value ?? "");
    }
    if (this.newComment() !== null) {
      this.newComment.set(null);
      return;
    }
    if (event.button === 2) {
      return;
    }
    this.focus();
    this.surface().nativeElement.setPointerCapture(event.pointerId);
    const world = this.worldPoint(event);
    const tool = this.activeTool();
    if (tool === "hand" || event.button === 1) {
      const vp = this.ui.viewport();
      this.gesture = { kind: "pan", startScreen: this.screenPoint(event), startViewport: { x: vp.x, y: vp.y } };
      return;
    }
    this.ui.openComment.set(null);
    switch (tool) {
      case "pen":
        this.gesture = { kind: "draw", origin: world, points: [pointOf(0, 0, event)] };
        this.updateDraft();
        return;
      case "eraser":
        this.gesture = { kind: "erase", ids: new Set() };
        this.eraseAt(world);
        return;
      case "rect":
      case "ellipse":
      case "arrow":
        this.gesture = { kind: "shape", origin: world, current: world };
        this.updateDraft();
        return;
      case "text":
        this.editing.set({ id: null, kind: "text", x: world.x, y: world.y - TEXT_SIZE * 0.65, w: null, h: null, fontSize: TEXT_SIZE, color: this.ui.color(), text: "" });
        this.ui.tool.set("select");
        this.focusEditorSoon();
        return;
      case "note": {
        const x = world.x - NOTE_SIZE / 2;
        const y = world.y - NOTE_SIZE / 2;
        const id = this.store.create({ kind: "note", x, y, w: NOTE_SIZE, h: NOTE_SIZE, text: "", color: this.ui.noteColor() });
        this.ui.select([id]);
        this.ui.tool.set("select");
        this.editing.set({ id, kind: "note", x, y, w: NOTE_SIZE, h: NOTE_SIZE, fontSize: NOTE_FONT_SIZE, color: this.ui.noteColor(), text: "" });
        this.focusEditorSoon();
        return;
      }
      case "comment":
        this.newComment.set(world);
        this.ui.tool.set("select");
        return;
      case "select":
        this.startSelectGesture(event, world);
        return;
    }
  }

  private startSelectGesture(event: PointerEvent, world: Point): void {
    const handle = this.handle();
    const tolerance = this.tolerance();
    const [selectedId] = [...this.ui.selection()];
    if (handle !== null && selectedId !== undefined && Math.abs(world.x - handle.x) <= tolerance * 1.5 && Math.abs(world.y - handle.y) <= tolerance * 1.5) {
      const start = this.store.element(selectedId)?.data;
      if (start !== undefined) {
        this.gesture = { kind: "resize", id: selectedId, origin: world, start };
        return;
      }
    }
    const hit = topmostAt(this.rendered(), world, tolerance);
    if (hit === undefined) {
      if (!event.shiftKey) {
        this.ui.clearSelection();
      }
      this.gesture = { kind: "marquee", origin: world, current: world, additive: event.shiftKey };
      return;
    }
    const selection = this.ui.selection();
    if (event.shiftKey) {
      const next = new Set(selection);
      if (next.has(hit.id)) {
        next.delete(hit.id);
      } else {
        next.add(hit.id);
      }
      this.ui.select(next);
    } else if (!selection.has(hit.id)) {
      this.ui.select([hit.id]);
    }
    this.gesture = { kind: "move", origin: world, ids: [...this.ui.selection()], dx: 0, dy: 0 };
  }

  protected onPinDown(event: PointerEvent, id: string): void {
    event.stopPropagation();
    if (this.ui.tool() === "eraser") {
      this.store.remove([id]);
      return;
    }
    this.ui.select([id]);
    this.ui.openComment.set(this.ui.openComment() === id ? null : id);
  }

  protected onPointerMove(event: PointerEvent): void {
    const gesture = this.gesture;
    if (gesture === undefined) {
      return;
    }
    const world = this.worldPoint(event);
    switch (gesture.kind) {
      case "pan": {
        const screen = this.screenPoint(event);
        const zoom = this.ui.viewport().zoom;
        this.ui.viewport.set({ zoom, x: gesture.startViewport.x - (screen.x - gesture.startScreen.x) / zoom, y: gesture.startViewport.y - (screen.y - gesture.startScreen.y) / zoom });
        return;
      }
      case "draw": {
        const last = gesture.points[gesture.points.length - 1];
        const dx = world.x - gesture.origin.x;
        const dy = world.y - gesture.origin.y;
        if (last !== undefined && Math.hypot(dx - last[0], dy - last[1]) * this.ui.viewport().zoom < 1.5) {
          return;
        }
        if (gesture.points.length < 4000) {
          gesture.points.push(pointOf(round(dx), round(dy), event));
          this.updateDraft();
        }
        return;
      }
      case "shape":
        gesture.current = world;
        this.updateDraft();
        return;
      case "erase":
        this.eraseAt(world);
        return;
      case "move": {
        gesture.dx = world.x - gesture.origin.x;
        gesture.dy = world.y - gesture.origin.y;
        const next = new Map<string, BoardElementData>();
        for (const id of gesture.ids) {
          const data = this.store.element(id)?.data;
          if (data !== undefined) {
            next.set(id, moved(data, gesture.dx, gesture.dy));
          }
        }
        this.overrides.set(next);
        return;
      }
      case "resize": {
        const resized = resize(gesture.start, world.x - gesture.origin.x, world.y - gesture.origin.y, event.shiftKey);
        this.overrides.set(new Map([[gesture.id, resized]]));
        return;
      }
      case "marquee":
        gesture.current = world;
        this.marquee.set(rectFrom(gesture.origin, world));
        return;
    }
  }

  protected onPointerUp(): void {
    const gesture = this.gesture;
    this.gesture = undefined;
    if (gesture === undefined) {
      return;
    }
    switch (gesture.kind) {
      case "pan":
        return;
      case "draw": {
        const draft = this.draft();
        this.draft.set(null);
        if (draft !== null) {
          this.store.create(draft);
        }
        return;
      }
      case "shape": {
        const draft = this.draft();
        this.draft.set(null);
        if (draft !== null && draft.kind === "shape" && Math.hypot(draft.w, draft.h) * this.ui.viewport().zoom >= 4) {
          const id = this.store.create(draft);
          this.ui.tool.set("select");
          this.ui.select([id]);
        }
        return;
      }
      case "erase":
        this.hidden.set(new Set());
        this.store.remove([...gesture.ids]);
        return;
      case "move": {
        this.overrides.set(new Map());
        if (Math.hypot(gesture.dx, gesture.dy) * this.ui.viewport().zoom >= 1) {
          this.store.update(
            gesture.ids.flatMap((id) => {
              const data = this.store.element(id)?.data;
              return data === undefined ? [] : [{ id, patch: { x: round(data.x + gesture.dx), y: round(data.y + gesture.dy) } }];
            }),
          );
        }
        return;
      }
      case "resize": {
        const preview = this.overrides().get(gesture.id);
        this.overrides.set(new Map());
        if (preview !== undefined) {
          this.store.update([{ id: gesture.id, patch: sizePatch(preview) }]);
        }
        return;
      }
      case "marquee": {
        this.marquee.set(null);
        const box = rectFrom(gesture.origin, gesture.current);
        if (box.w * this.ui.viewport().zoom < 3 && box.h * this.ui.viewport().zoom < 3) {
          return;
        }
        const inside = this.store
          .elements()
          .filter((element) => intersects(box, elementBounds(element.data)))
          .map((element) => element.id);
        this.ui.select(gesture.additive ? [...this.ui.selection(), ...inside] : inside);
        return;
      }
    }
  }

  private updateDraft(): void {
    const gesture = this.gesture;
    if (gesture?.kind === "draw") {
      this.draft.set({ kind: "stroke", x: round(gesture.origin.x), y: round(gesture.origin.y), points: [...gesture.points], color: this.ui.color(), size: this.ui.size() });
    } else if (gesture?.kind === "shape") {
      const tool = this.ui.tool();
      const shape = tool === "ellipse" ? "ellipse" : tool === "arrow" ? "arrow" : "rect";
      this.draft.set({
        kind: "shape",
        shape,
        x: round(gesture.origin.x),
        y: round(gesture.origin.y),
        w: round(gesture.current.x - gesture.origin.x),
        h: round(gesture.current.y - gesture.origin.y),
        color: this.ui.color(),
        fill: null,
        size: this.ui.size(),
      });
    }
  }

  private eraseAt(world: Point): void {
    const gesture = this.gesture;
    if (gesture?.kind !== "erase") {
      return;
    }
    const hit = topmostAt(this.rendered(), world, this.tolerance());
    if (hit !== undefined && !gesture.ids.has(hit.id)) {
      gesture.ids.add(hit.id);
      this.hidden.set(new Set(gesture.ids));
    }
  }

  protected onWheel(event: WheelEvent): void {
    event.preventDefault();
    const vp = this.ui.viewport();
    if (event.ctrlKey || event.metaKey) {
      const zoom = clampZoom(vp.zoom * Math.exp(-event.deltaY * 0.01));
      this.ui.viewport.set(zoomAt(vp, this.screenPoint(event), zoom));
      return;
    }
    this.ui.viewport.set({ ...vp, x: vp.x + event.deltaX / vp.zoom, y: vp.y + event.deltaY / vp.zoom });
  }

  protected onDoubleClick(event: MouseEvent): void {
    const world = this.worldPoint(event);
    const hit = topmostAt(this.rendered(), world, this.tolerance());
    if (hit?.data.kind === "text" || hit?.data.kind === "note") {
      this.startEditing(hit);
      return;
    }
    if (hit?.data.kind === "knowledge") {
      // A double click on a knowledge card opens the entry in the Knowledge tab.
      const { workspaceId, projectId } = this.store.scope;
      void this.router.navigate(["/w", workspaceId, "p", projectId], { queryParams: { tab: "knowledge", view: null, entry: hit.data.entryId } });
      return;
    }
    if (hit === undefined && this.ui.tool() === "select") {
      this.editing.set({ id: null, kind: "text", x: world.x, y: world.y - TEXT_SIZE * 0.65, w: null, h: null, fontSize: TEXT_SIZE, color: this.ui.color(), text: "" });
      this.focusEditorSoon();
    }
  }

  /** Opens the text field for a text or a note. */
  startEditing(element: BoardElement): void {
    const data = element.data;
    if (data.kind === "text") {
      this.editing.set({ id: element.id, kind: "text", x: data.x, y: data.y, w: data.w, h: null, fontSize: data.fontSize, color: data.color, text: data.text });
    } else if (data.kind === "note") {
      this.editing.set({ id: element.id, kind: "note", x: data.x, y: data.y, w: data.w, h: data.h, fontSize: NOTE_FONT_SIZE, color: data.color, text: data.text });
    } else {
      return;
    }
    this.ui.select([element.id]);
    this.focusEditorSoon();
  }

  private focusEditorSoon(): void {
    afterNextRender(
      () => {
        const editor = this.editor()?.nativeElement;
        editor?.focus();
        editor?.setSelectionRange(editor.value.length, editor.value.length);
      },
      { injector: this.injector },
    );
  }

  protected onEditorKey(event: KeyboardEvent, editor: HTMLTextAreaElement): void {
    event.stopPropagation();
    if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
      event.preventDefault();
      this.commitEditing(editor.value);
      this.focus();
    }
  }

  /** Commits the text: new text is created, emptied text is deleted (notes may be empty). */
  commitEditing(value: string): void {
    const editing = this.editing();
    if (editing === null) {
      return;
    }
    this.editing.set(null);
    const text = value.replace(/\s+$/, "");
    if (editing.id === null) {
      if (text.trim() !== "") {
        const id = this.store.create({ kind: "text", x: round(editing.x), y: round(editing.y), w: null, text, fontSize: editing.fontSize, color: editing.color });
        this.ui.select([id]);
      }
      return;
    }
    if (editing.kind === "text" && text.trim() === "") {
      this.store.remove([editing.id]);
      return;
    }
    if (text !== editing.text) {
      this.store.update([{ id: editing.id, patch: { text } }]);
    }
  }

  protected createComment(point: Point, text: string): void {
    this.newComment.set(null);
    const id = this.store.create({ kind: "comment", x: round(point.x), y: round(point.y), text, resolved: false, replies: [] });
    this.ui.select([id]);
  }

  // ---------------------------------------------------------------- Keyboard, paste, drop

  protected onKeyDown(event: KeyboardEvent): void {
    const mod = event.ctrlKey || event.metaKey;
    if (event.key === " " && !this.spaceHeld()) {
      event.preventDefault();
      this.spaceHeld.set(true);
      return;
    }
    if (mod && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) {
        this.store.redo();
      } else {
        this.store.undo();
      }
      return;
    }
    if (mod && event.key.toLowerCase() === "y") {
      event.preventDefault();
      this.store.redo();
      return;
    }
    if (mod && event.key.toLowerCase() === "a") {
      event.preventDefault();
      this.ui.select(this.store.elements().map((element) => element.id));
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      this.store.remove([...this.ui.selection()]);
      this.ui.clearSelection();
      return;
    }
    if (event.key === "Escape") {
      this.ui.clearSelection();
      this.ui.openComment.set(null);
      this.ui.tool.set("select");
      return;
    }
    if (event.key === "Enter") {
      const [only] = [...this.ui.selection()];
      const element = only === undefined ? undefined : this.store.element(only);
      if (element !== undefined) {
        event.preventDefault();
        this.startEditing(element);
      }
      return;
    }
    const nudge = ARROWS[event.key];
    if (nudge !== undefined && this.ui.selection().size > 0) {
      event.preventDefault();
      const step = event.shiftKey ? 10 : 1;
      this.store.update(
        [...this.ui.selection()].flatMap((id) => {
          const data = this.store.element(id)?.data;
          return data === undefined ? [] : [{ id, patch: { x: data.x + nudge.x * step, y: data.y + nudge.y * step } }];
        }),
      );
      return;
    }
    if (!mod && !event.altKey) {
      const tool = TOOL_KEYS[event.key.toLowerCase()];
      if (tool !== undefined) {
        this.ui.tool.set(tool);
      }
    }
  }

  protected onKeyUp(event: KeyboardEvent): void {
    if (event.key === " ") {
      this.spaceHeld.set(false);
    }
  }

  private onPaste(event: ClipboardEvent): void {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)) {
      return;
    }
    if (!this.surface().nativeElement.isConnected || this.surface().nativeElement.offsetParent === null) {
      return;
    }
    const files = imageFiles(event.clipboardData?.files);
    if (files.length > 0) {
      event.preventDefault();
      this.imagesDropped.emit({ files, at: this.center() });
      return;
    }
    const text = event.clipboardData?.getData("text/plain").trim() ?? "";
    if (text !== "" && document.activeElement === this.surface().nativeElement) {
      event.preventDefault();
      const at = this.center();
      const id = this.store.create({ kind: "text", x: round(at.x), y: round(at.y), w: text.length > 60 ? 480 : null, text: text.slice(0, 10_000), fontSize: TEXT_SIZE, color: this.ui.color() });
      this.ui.select([id]);
    }
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    const files = imageFiles(event.dataTransfer?.files);
    if (files.length > 0) {
      this.imagesDropped.emit({ files, at: this.worldPoint(event) });
    }
  }

  /** Shows an element (e.g. from the history) at the center of the view and selects it. */
  reveal(id: string): void {
    const element = this.store.element(id);
    if (element === undefined) {
      return;
    }
    const box = elementBounds(element.data);
    const { width, height } = this.size();
    const zoom = this.ui.viewport().zoom;
    this.ui.viewport.set({ zoom, x: box.x + box.w / 2 - width / 2 / zoom, y: box.y + box.h / 2 - height / 2 / zoom });
    this.ui.select([id]);
    if (element.data.kind === "comment") {
      this.ui.openComment.set(id);
    }
  }

  /** Bounding box of all elements (for "Show all"). */
  contentBounds(): BoardBounds | undefined {
    return unionBounds(this.store.elements().map((element) => element.data));
  }

  protected hits = hits;
}

const ARROWS: Readonly<Record<string, Point>> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/** Point of a stroke; with a pen including pressure. */
function pointOf(x: number, y: number, event: PointerEvent): BoardPoint {
  return event.pointerType === "pen" ? [x, y, Math.min(1, Math.max(0, event.pressure))] : [x, y];
}

/** The images of a file list (paste, drop). */
function imageFiles(list: FileList | undefined): File[] {
  const files: File[] = [];
  for (const file of Array.from(list ?? [])) {
    if (file.type.startsWith("image/")) {
      files.push(file);
    }
  }
  return files;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/** New size when dragging the handle; images keep their aspect ratio (except with Shift). */
function resize(start: BoardElementData, dx: number, dy: number, free: boolean): BoardElementData {
  switch (start.kind) {
    case "note":
      return { ...start, w: Math.max(40, start.w + dx), h: Math.max(40, start.h + dy) };
    case "knowledge":
      return { ...start, w: Math.max(160, start.w + dx), h: Math.max(56, start.h + dy) };
    case "image": {
      if (free) {
        return { ...start, w: Math.max(16, start.w + dx), h: Math.max(16, start.h + dy) };
      }
      const scale = Math.max(16 / start.w, (start.w + dx) / start.w);
      return { ...start, w: start.w * scale, h: start.h * scale };
    }
    case "shape":
      return { ...start, w: start.w + dx, h: start.h + dy };
    case "text": {
      const box = elementBounds(start);
      const scale = Math.max(0.2, (box.w + dx) / Math.max(box.w, 1));
      return { ...start, fontSize: Math.min(200, Math.max(8, Math.round(start.fontSize * scale))) };
    }
    default:
      return start;
  }
}

function sizePatch(data: BoardElementData): BoardPatch {
  switch (data.kind) {
    case "knowledge":
    case "note":
    case "image":
      return { w: round(data.w), h: round(data.h) };
    case "shape":
      return { w: round(data.w), h: round(data.h) };
    case "text":
      return { fontSize: data.fontSize };
    default:
      return {};
  }
}
