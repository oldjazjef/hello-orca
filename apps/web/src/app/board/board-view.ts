import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, type OnInit, output, signal, untracked, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideHistory, lucideMaximize, lucideMessageSquare, lucideMinus, lucidePlus, lucideScan, lucideX } from "@ng-icons/lucide";
import { boardImagePath, type ChatMessage } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { BoardActivity } from "./board-activity";
import { BoardCanvas } from "./board-canvas";
import { BoardList } from "./board-list";
import { BoardPicker } from "./board-picker";
import { fitImage, fitViewport, type Point, zoomAt } from "./board-geometry";
import { BoardStore } from "./board-store";
import { BoardTask } from "./board-task";
import { BoardToolbar } from "./board-toolbar";
import { t } from "../i18n/i18n";
import { BoardUi, clampZoom } from "./board-ui";

/**
 * Board of a project: a free surface for drawing, writing, notes, images and comments. Humans and agents work on the
 * same board; changes appear live. As a tab or as a side panel next to the chat (`compact`). Images end up in the
 * files area under `board/`.
 */
@Component({
  selector: "orca-board-view",
  imports: [BoardCanvas, BoardToolbar, BoardActivity, BoardTask, BoardPicker, NgIcon],
  providers: [BoardStore, BoardUi, BoardList, provideIcons({ lucideHistory, lucideMessageSquare, lucideMinus, lucidePlus, lucideScan, lucideMaximize, lucideX })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class.compact]": "compact()", "data-testid": "board-view" },
  template: `
    <div class="stage">
      <orca-board-canvas class="canvas" [imageUrl]="imageUrl" (imagesDropped)="addImages($event.files, $event.at)" />

      <input #fileInput type="file" accept="image/*" multiple hidden data-testid="board-image-input" (change)="onFilesPicked(fileInput)" />

      <!-- Top row: board picker, tools, buttons on the right; wraps instead of overlapping on narrow boards. -->
      <div class="top">
      <orca-board-picker class="picker" />
      <orca-board-toolbar class="toolbar" (pickImage)="fileInput.click()" />

      <div class="corner top-right">
        @if (compact()) {
          <button type="button" class="btn btn-sm btn-icon" [attr.aria-label]="t('board.view.close')" [attr.title]="t('board.view.close')" (click)="close()">
            <ng-icon name="lucideX" aria-hidden="true" />
          </button>
        }
        <button
          type="button"
          class="btn btn-sm"
          [class.on]="ui.sidebarOpen()"
          [attr.aria-pressed]="ui.sidebarOpen()"
          data-testid="board-activity-toggle"
          [attr.aria-label]="t('board.view.activity')"
          [attr.title]="t('board.view.activity')"
          (click)="ui.sidebarOpen.set(!ui.sidebarOpen())"
        >
          <ng-icon name="lucideHistory" aria-hidden="true" />
          @if (!compact() && !chatOpen()) {
            {{ t("board.view.activity") }}
          }
        </button>
        @if (chatOpen() !== undefined) {
          <button type="button" class="btn btn-sm" [class.on]="chatOpen()" [attr.aria-pressed]="chatOpen()" data-testid="board-chat-toggle" (click)="toggleChat.emit()">
            <ng-icon name="lucideMessageSquare" aria-hidden="true" />
            {{ t("board.view.chat") }}
          </button>
        }
      </div>
      </div>

      <orca-board-task class="task" [workspaceId]="workspaceId()" [projectId]="projectId()" (started)="taskStarted.emit($event)" />

      <div class="corner bottom-left zoom" role="group" [attr.aria-label]="t('board.view.zoom')">
        <button type="button" class="btn btn-sm btn-icon" [attr.aria-label]="t('board.view.zoomOut')" (click)="zoomBy(1 / 1.25)"><ng-icon name="lucideMinus" aria-hidden="true" /></button>
        <button type="button" class="btn btn-sm percent" [attr.title]="t('board.view.zoomReset')" (click)="zoomTo(1)">{{ ui.zoomPercent() }} %</button>
        <button type="button" class="btn btn-sm btn-icon" [attr.aria-label]="t('board.view.zoomIn')" (click)="zoomBy(1.25)"><ng-icon name="lucidePlus" aria-hidden="true" /></button>
        <button type="button" class="btn btn-sm btn-icon" [attr.aria-label]="t('board.view.fit')" [attr.title]="t('board.view.fit')" data-testid="board-fit" (click)="fit()"><ng-icon name="lucideScan" aria-hidden="true" /></button>
      </div>

      @if (store.loading()) {
        <p class="status" role="status">{{ t("board.view.loading") }}</p>
      } @else if (store.elements().length === 0 && !hintDismissed()) {
        <p class="status hint" data-testid="board-empty">{{ t("board.view.empty") }}</p>
      }
      @if (store.error() ?? uploadError(); as message) {
        <p class="toast" role="alert" data-testid="board-error">{{ message }}</p>
      }
      @if (uploading() > 0) {
        <p class="toast info" role="status">{{ uploading() === 1 ? t("board.view.uploadingOne") : t("board.view.uploadingMany", { count: uploading() }) }}</p>
      }
    </div>
    @if (ui.sidebarOpen()) {
      <orca-board-activity class="activity" (reveal)="canvas().reveal($event)" />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex: 1;
      min-block-size: 0;
      min-inline-size: 0;
    }
    .stage {
      position: relative;
      flex: 1;
      min-inline-size: 0;
    }
    .canvas {
      position: absolute;
      inset: 0;
    }
    .top {
      position: absolute;
      inset-block-start: calc(var(--spacing) * 3);
      inset-inline: calc(var(--spacing) * 3);
      z-index: 4;
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: calc(var(--spacing) * 2);
      pointer-events: none;
    }
    .picker,
    .top .corner {
      flex: none;
      pointer-events: auto;
    }
    .toolbar {
      flex: 1 1 18rem;
      min-inline-size: 0;
    }
    /* Narrow (side panel): picker and buttons in the first row, tools below. */
    :host(.compact) .toolbar {
      order: 3;
      flex-basis: 100%;
    }
    .corner {
      position: absolute;
      z-index: 4;
      display: flex;
      gap: calc(var(--spacing) * 1);
    }
    .top .corner {
      position: static;
    }
    .bottom-left {
      inset-block-end: calc(var(--spacing) * 3);
      inset-inline-start: calc(var(--spacing) * 3);
    }
    .zoom .btn,
    .top-right .btn {
      background: var(--card);
    }
    .btn.on {
      background: var(--accent);
      color: var(--accent-foreground);
    }
    .percent {
      min-inline-size: 3.75rem;
      font-variant-numeric: tabular-nums;
    }
    .status {
      position: absolute;
      inset-block-start: 45%;
      inset-inline: 0;
      margin-inline: auto;
      max-inline-size: 26rem;
      text-align: center;
      pointer-events: none;
    }
    .task {
      position: absolute;
      inset-block-end: calc(var(--spacing) * 3);
      inset-inline: calc(var(--spacing) * 3);
      z-index: 5;
    }
    .toast {
      position: absolute;
      inset-block-end: calc(var(--spacing) * 16);
      inset-inline-start: 50%;
      z-index: 5;
      translate: -50% 0;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 4);
      border-radius: var(--control-radius);
      background: var(--danger-bg);
      color: var(--danger-fg);
      font-size: var(--text-sm);
      box-shadow: var(--shadow-sm);
    }
    .toast.info {
      background: var(--info-bg);
      color: var(--info-fg);
    }
    .activity {
      flex: none;
      inline-size: 20rem;
      border-inline-start: var(--border-width) solid var(--border);
    }
    @media (max-width: 48rem) {
      .activity {
        position: absolute;
        inset: 0;
        z-index: 8;
        inline-size: auto;
      }
    }
  `,
})
export class BoardView implements OnInit {
  protected readonly t = t;
  protected readonly store = inject(BoardStore);
  protected readonly ui = inject(BoardUi);
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  /** As a side panel next to the chat (narrow, with close). */
  readonly compact = input(false);
  /** Close (side panel only). */
  readonly closeBoard = input<(() => void) | undefined>(undefined);
  /** Chat open next to the board; `undefined` = no button (e.g. in the side panel next to the chat). */
  readonly chatOpen = input<boolean | undefined>(undefined);
  readonly toggleChat = output();
  /** A task from the board arrived in the chat. */
  readonly taskStarted = output<ChatMessage>();

  protected readonly canvas = viewChild.required(BoardCanvas);
  protected readonly uploading = signal(0);
  protected readonly uploadError = signal<string | null>(null);
  protected readonly hintDismissed = signal(false);
  /** Show the content once the newly opened board has loaded. */
  private fitPending = true;
  protected readonly boards = inject(BoardList);

  constructor() {
    // Opening another board: load it, forget the selection and fit its content once it is there.
    effect(() => {
      const boardId = this.boards.currentId();
      if (boardId === null) {
        return;
      }
      untracked(() => {
        this.ui.clearSelection();
        this.ui.openComment.set(null);
        this.fitPending = true;
        this.store.show(boardId);
      });
    });
    effect(() => {
      if (this.store.loading() || !this.fitPending) {
        return;
      }
      untracked(() => {
        this.fitPending = false;
        if (this.store.elements().length > 0) {
          // After the canvas has its size.
          setTimeout(() => {
            this.fit();
          });
        }
      });
    });
  }

  protected readonly imageUrl = (fileId: string): string => `${this.api.filesPath(this.workspaceId(), this.projectId())}/${fileId}/content`;

  ngOnInit(): void {
    this.store.start(this.workspaceId(), this.projectId());
    this.boards.start(this.workspaceId(), this.projectId());
  }

  protected close(): void {
    this.closeBoard()?.();
  }

  protected fit(): void {
    const { width, height } = this.canvas().size();
    this.ui.viewport.set(fitViewport(this.canvas().contentBounds(), width, height));
  }

  protected zoomBy(factor: number): void {
    this.zoomTo(this.ui.viewport().zoom * factor);
  }

  protected zoomTo(zoom: number): void {
    const { width, height } = this.canvas().size();
    this.ui.viewport.set(zoomAt(this.ui.viewport(), { x: width / 2, y: height / 2 }, clampZoom(zoom)));
  }

  protected onFilesPicked(field: HTMLInputElement): void {
    const files = [...(field.files ?? [])];
    field.value = "";
    if (files.length > 0) {
      this.addImages(files, this.canvas().center());
    }
  }

  /** Uploads images to the files area (`board/…`) and places them side by side on the board from the point. */
  protected addImages(files: readonly File[], at: Point): void {
    this.uploadError.set(null);
    let offsetX = 0;
    for (const file of files) {
      const slot = offsetX;
      this.uploading.update((value) => value + 1);
      void imageSize(file).then((natural) => {
        const size = fitImage(natural.width, natural.height);
        offsetX += size.w + 24;
        const path = boardImagePath(file.name || "image.png", new Date(), crypto.randomUUID().slice(0, 8));
        this.api
          .uploadFile(this.workspaceId(), this.projectId(), path, file)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (stored) => {
              this.uploading.update((value) => value - 1);
              const id = this.store.create({ kind: "image", x: Math.round(at.x - size.w / 2 + slot), y: Math.round(at.y - size.h / 2), w: size.w, h: size.h, fileId: stored.id, path: stored.path });
              this.ui.tool.set("select");
              this.ui.select([id]);
            },
            error: (error: unknown) => {
              this.uploading.update((value) => value - 1);
              this.uploadError.set(apiErrorMessage(error, t("board.view.uploadFailed", { name: file.name })));
            },
          });
      });
    }
  }
}

/** Natural size of an image; a default on errors. */
async function imageSize(file: Blob): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { width: 480, height: 320 };
  }
}
