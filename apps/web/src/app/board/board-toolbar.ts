import { ChangeDetectionStrategy, Component, computed, inject, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideArrowUpRight,
  lucideCircle,
  lucideEraser,
  lucideHand,
  lucideImagePlus,
  lucideMessageSquare,
  lucideMousePointer2,
  lucidePencil,
  lucideRedo2,
  lucideSquare,
  lucideStickyNote,
  lucideType,
  lucideUndo2,
} from "@ng-icons/lucide";
import { BOARD_NOTE_COLORS, BOARD_PALETTE } from "@orca/protocol";
import { BoardStore } from "./board-store";
import { type BoardTool, BoardUi, STROKE_SIZES } from "./board-ui";

interface ToolButton {
  readonly id: BoardTool;
  readonly label: string;
  readonly key: string;
  readonly icon: string;
}

const TOOLS: readonly ToolButton[] = [
  { id: "select", label: "Auswählen", key: "V", icon: "lucideMousePointer2" },
  { id: "hand", label: "Verschieben", key: "H", icon: "lucideHand" },
  { id: "pen", label: "Stift", key: "P", icon: "lucidePencil" },
  { id: "eraser", label: "Radierer", key: "E", icon: "lucideEraser" },
  { id: "rect", label: "Rechteck", key: "R", icon: "lucideSquare" },
  { id: "ellipse", label: "Ellipse", key: "O", icon: "lucideCircle" },
  { id: "arrow", label: "Pfeil", key: "A", icon: "lucideArrowUpRight" },
  { id: "text", label: "Text", key: "T", icon: "lucideType" },
  { id: "note", label: "Notiz", key: "N", icon: "lucideStickyNote" },
  { id: "comment", label: "Kommentar", key: "C", icon: "lucideMessageSquare" },
];

/** Werkzeugleiste des Boards: Werkzeuge, Bild, Rückgängig sowie Farben und Strichstärke des aktiven Werkzeugs. */
@Component({
  selector: "orca-board-toolbar",
  imports: [NgIcon],
  providers: [
    provideIcons({
      lucideMousePointer2,
      lucideHand,
      lucidePencil,
      lucideEraser,
      lucideSquare,
      lucideCircle,
      lucideArrowUpRight,
      lucideType,
      lucideStickyNote,
      lucideMessageSquare,
      lucideImagePlus,
      lucideUndo2,
      lucideRedo2,
    }),
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bar" role="toolbar" aria-label="Werkzeuge des Boards">
      @for (tool of tools; track tool.id) {
        <button
          type="button"
          class="tool"
          [class.active]="ui.tool() === tool.id"
          [attr.aria-pressed]="ui.tool() === tool.id"
          [attr.title]="tool.label + ' (' + tool.key + ')'"
          [attr.aria-label]="tool.label"
          [attr.data-testid]="'board-tool-' + tool.id"
          (click)="ui.tool.set(tool.id)"
        >
          <ng-icon [name]="tool.icon" aria-hidden="true" />
        </button>
      }
      <span class="sep" aria-hidden="true"></span>
      <button type="button" class="tool" title="Bild einfügen (oder einfügen mit Strg+V, hineinziehen)" aria-label="Bild einfügen" data-testid="board-image" (click)="pickImage.emit()">
        <ng-icon name="lucideImagePlus" aria-hidden="true" />
      </button>
      <span class="sep" aria-hidden="true"></span>
      <button type="button" class="tool" title="Rückgängig (Strg+Z)" aria-label="Rückgängig" [disabled]="!store.canUndo()" (click)="store.undo()">
        <ng-icon name="lucideUndo2" aria-hidden="true" />
      </button>
      <button type="button" class="tool" title="Wiederholen (Strg+Umschalt+Z)" aria-label="Wiederholen" [disabled]="!store.canRedo()" (click)="store.redo()">
        <ng-icon name="lucideRedo2" aria-hidden="true" />
      </button>
    </div>

    @if (showStyle()) {
      <div class="bar style" role="group" aria-label="Farbe und Stärke">
        @if (ui.tool() === "note" || selectionIsNote()) {
          @for (color of noteColors; track color) {
            <button
              type="button"
              class="swatch"
              [style.background]="color"
              [class.active]="ui.noteColor() === color"
              [attr.aria-label]="'Notizfarbe ' + color"
              (click)="pickNoteColor(color)"
            ></button>
          }
        } @else {
          @for (color of palette; track color) {
            <button
              type="button"
              class="swatch"
              [class.ink]="$first"
              [style.background]="$first ? null : color"
              [class.active]="ui.color() === color"
              [attr.aria-label]="'Farbe ' + color"
              [attr.data-testid]="'board-color-' + $index"
              (click)="pickColor(color)"
            ></button>
          }
          @if (showSize()) {
            <span class="sep" aria-hidden="true"></span>
            @for (option of sizes; track option.id) {
              <button
                type="button"
                class="size"
                [class.active]="ui.size() === option.size"
                [attr.aria-label]="option.label"
                [attr.title]="option.label"
                (click)="pickSize(option.size)"
              >
                <span class="dot" [style.inline-size.px]="option.size + 2" [style.block-size.px]="option.size + 2"></span>
              </button>
            }
          }
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: calc(var(--spacing) * 2);
      pointer-events: none;
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 0.5);
      padding: calc(var(--spacing) * 1);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-md, var(--shadow-sm));
      pointer-events: auto;
    }
    .tool,
    .size {
      display: inline-grid;
      place-items: center;
      inline-size: 2.125rem;
      block-size: 2.125rem;
      border: 0;
      border-radius: var(--control-radius);
      background: transparent;
      color: var(--foreground);
      font-size: 1.1rem;
      cursor: pointer;
    }
    .tool:hover:not(:disabled),
    .size:hover {
      background: var(--muted);
    }
    .tool.active,
    .size.active {
      background: var(--accent);
      color: var(--accent-foreground);
    }
    .tool:disabled {
      opacity: 0.4;
      cursor: default;
    }
    .sep {
      inline-size: var(--border-width);
      block-size: 1.5rem;
      margin-inline: calc(var(--spacing) * 1);
      background: var(--border);
    }
    .swatch {
      inline-size: 1.5rem;
      block-size: 1.5rem;
      margin: calc(var(--spacing) * 0.5);
      border: var(--border-width) solid var(--border);
      border-radius: var(--pill-radius);
      cursor: pointer;
    }
    .swatch.ink {
      background: var(--board-ink);
    }
    .swatch.active {
      outline: var(--focus-width) solid var(--ring);
      outline-offset: var(--focus-offset);
    }
    .dot {
      display: block;
      border-radius: var(--pill-radius);
      background: currentColor;
    }
  `,
})
export class BoardToolbar {
  protected readonly ui = inject(BoardUi);
  protected readonly store = inject(BoardStore);
  protected readonly tools = TOOLS;
  protected readonly palette = BOARD_PALETTE;
  protected readonly noteColors = BOARD_NOTE_COLORS;
  protected readonly sizes = STROKE_SIZES;

  readonly pickImage = output();

  private readonly selectedKinds = computed(() => new Set([...this.ui.selection()].map((id) => this.store.element(id)?.data.kind)));
  protected readonly selectionIsNote = computed(() => {
    const kinds = this.selectedKinds();
    return kinds.size === 1 && kinds.has("note");
  });
  protected readonly showStyle = computed(() => {
    const tool = this.ui.tool();
    if (tool === "pen" || tool === "rect" || tool === "ellipse" || tool === "arrow" || tool === "text" || tool === "note") {
      return true;
    }
    const kinds = this.selectedKinds();
    return tool === "select" && kinds.size > 0 && !kinds.has("image") && !kinds.has("comment");
  });
  protected readonly showSize = computed(() => {
    const tool = this.ui.tool();
    if (tool === "pen" || tool === "rect" || tool === "ellipse" || tool === "arrow") {
      return true;
    }
    const kinds = this.selectedKinds();
    return tool === "select" && [...kinds].every((kind) => kind === "stroke" || kind === "shape");
  });

  protected pickColor(color: string): void {
    this.ui.color.set(color);
    this.restyle((kind) => (kind === "stroke" || kind === "shape" || kind === "text" ? { color } : undefined));
  }

  protected pickNoteColor(color: string): void {
    this.ui.noteColor.set(color);
    this.restyle((kind) => (kind === "note" ? { color } : undefined));
  }

  protected pickSize(size: number): void {
    this.ui.size.set(size);
    this.restyle((kind) => (kind === "stroke" || kind === "shape" ? { size } : undefined));
  }

  /** Wendet eine Farbe oder Stärke auf die Auswahl an (nur im Auswahlwerkzeug). */
  private restyle(patchFor: (kind: string) => { color?: string; size?: number } | undefined): void {
    if (this.ui.tool() !== "select") {
      return;
    }
    const changes = [...this.ui.selection()].flatMap((id) => {
      const element = this.store.element(id);
      const patch = element === undefined ? undefined : patchFor(element.data.kind);
      return patch === undefined ? [] : [{ id, patch }];
    });
    this.store.update(changes);
  }
}
