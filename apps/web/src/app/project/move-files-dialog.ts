import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, linkedSignal, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type MoveFilesResponse, type MoveItem, type MoveProblem, planMoves, type ProjectFile } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { localizedPathProblem } from "./file-path-problem";
import { normalizeFolder, parentFolder } from "./file-tree";

/** Rename one file or folder, or move a selection into another folder. */
export type MoveMode = "rename" | "move";

export interface MoveSource {
  readonly kind: "file" | "folder";
  readonly path: string;
  /** Only for files. */
  readonly fileId: string | undefined;
  /** Names of the references that use it. */
  readonly references: readonly string[];
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** Every folder of the project, by path. */
export function allFolders(files: readonly Pick<ProjectFile, "path">[]): readonly string[] {
  const folders = new Set<string>();
  for (const { path } of files) {
    for (let folder = parentFolder(path); folder !== ""; folder = parentFolder(folder)) {
      folders.add(folder);
    }
  }
  return [...folders].sort((a, b) => a.localeCompare(b));
}

/** The items of a move: same folder and a new name, or a new folder and the same names. */
export function moveItems(mode: MoveMode, sources: readonly MoveSource[], value: string): readonly MoveItem[] {
  return sources.map((source) => {
    const folder = mode === "rename" ? parentFolder(source.path) : normalizeFolder(value);
    const name = mode === "rename" ? value.trim() : nameOf(source.path);
    const to = folder === "" ? name : `${folder}/${name}`;
    return source.fileId === undefined ? { kind: "folder", from: source.path, to } : { kind: "file", fileId: source.fileId, to };
  });
}

function problemText(problem: MoveProblem): string {
  const { path } = problem;
  switch (problem.code) {
    case "missing":
      return t("project.files.move.problem.missing", { path });
    case "exists":
      return t("project.files.move.problem.exists", { path });
    case "inside_itself":
      return t("project.files.move.problem.insideItself", { path });
    case "overlap":
      return t("project.files.move.problem.overlap", { path });
    case "invalid_path":
      return localizedPathProblem(path) ?? path;
    case "reference_sheet":
      return t("project.files.move.problem.referenceSheet");
  }
}

/** Dialog to rename or move files and folders in Files; says which references are updated along with it. */
@Component({
  selector: "orca-move-files-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog],
  template: `
    <orca-dialog [heading]="heading()" (closed)="closed.emit()">
      <form class="form" (submit)="$event.preventDefault(); submit()" novalidate data-testid="move-dialog">
        <label class="field">
          {{ mode() === "rename" ? t("project.files.move.newName") : t("project.files.move.target") }}
          <input
            autocomplete="off"
            [value]="value()"
            (input)="onInput($event)"
            [attr.placeholder]="mode() === 'move' ? t('project.files.layout.root') : null"
            [attr.aria-invalid]="error() !== undefined"
            data-testid="move-input"
          />
        </label>
        @if (mode() === "move") {
          <p class="hint">{{ t("project.files.move.targetHint") }}</p>
          <div class="folders" role="group" [attr.aria-label]="t('project.files.move.folders')" data-testid="move-folders">
            <button type="button" class="folder" [attr.aria-pressed]="normalized() === ''" (click)="choose('')">{{ t("project.files.layout.root") }}</button>
            @for (folder of folders(); track folder) {
              <button type="button" class="folder" [attr.aria-pressed]="normalized() === folder" (click)="choose(folder)">{{ folder }}</button>
            }
          </div>
        }
        @if (references(); as names) {
          <p class="hint" data-testid="move-references">{{ t("project.files.move.referencesHint", { names }) }}</p>
        }
        @if (error(); as message) {
          <p class="field-error" role="alert" data-testid="move-error">{{ message }}</p>
        }
        <div class="inline-actions actions">
          <button type="button" (click)="closed.emit()">{{ t("project.files.move.cancel") }}</button>
          <button type="submit" class="btn btn-primary" [disabled]="busy()" data-testid="move-submit">{{ mode() === "rename" ? t("project.files.move.rename") : t("project.files.move.action") }}</button>
        </div>
      </form>
    </orca-dialog>
  `,
  styles: `
    .field {
      display: grid;
      gap: calc(var(--spacing) * 1);
    }
    .folders {
      display: grid;
      max-block-size: 14rem;
      overflow-y: auto;
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
    }
    .folder {
      border: 0;
      border-radius: 0;
      background: transparent;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      color: var(--popover-foreground);
      font: inherit;
      font-size: var(--text-sm);
      text-align: start;
      overflow-wrap: anywhere;
      cursor: pointer;
    }
    .folder:hover {
      background: var(--muted);
    }
    .folder[aria-pressed="true"] {
      background: var(--muted);
      color: var(--primary);
      font-weight: 600;
    }
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class MoveFilesDialog {
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly mode = input.required<MoveMode>();
  readonly sources = input.required<readonly MoveSource[]>();
  /** All files of the project, to offer the folders and to check the target. */
  readonly files = input.required<readonly ProjectFile[]>();
  /** The open folder: where a move starts from. */
  readonly folder = input("");
  readonly closed = output();
  readonly moved = output<MoveFilesResponse>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly t = t;
  protected readonly busy = signal(false);
  protected readonly error = signal<string | undefined>(undefined);
  protected readonly value = linkedSignal(() => (this.mode() === "rename" ? nameOf(this.sources()[0]?.path ?? "") : this.folder()));
  protected readonly normalized = computed(() => normalizeFolder(this.value()));

  protected readonly heading = computed(() => {
    const sources = this.sources();
    const name = nameOf(sources[0]?.path ?? "");
    if (this.mode() === "rename") {
      return t("project.files.move.renameHeading", { name });
    }
    return sources.length === 1 ? t("project.files.move.moveHeading", { name }) : t("project.files.move.moveHeadingMany", { count: sources.length });
  });

  /** Folders to choose from: not a moved folder itself or anything below it. */
  protected readonly folders = computed(() => {
    const moving = this.sources().filter((source) => source.kind === "folder").map((source) => source.path);
    return allFolders(this.files()).filter((folder) => !moving.some((path) => folder === path || folder.startsWith(`${path}/`)));
  });

  protected readonly references = computed(() => [...new Set(this.sources().flatMap((source) => source.references))].join(", "));

  protected onInput(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.choose(event.target.value);
    }
  }

  protected choose(value: string): void {
    this.value.set(value);
    this.error.set(undefined);
  }

  protected submit(): void {
    const items = moveItems(this.mode(), this.sources(), this.value());
    const problem = (this.mode() === "rename" && this.value().includes("/") ? t("project.files.move.problem.slash") : undefined) ?? items.map((item) => localizedPathProblem(item.to)).find((entry) => entry !== undefined);
    if (problem !== undefined) {
      this.error.set(problem);
      return;
    }
    const plan = planMoves(this.files(), items);
    if (!plan.ok) {
      this.error.set(problemText(plan.problem));
      return;
    }
    if (plan.moves.length === 0) {
      this.closed.emit();
      return;
    }
    this.busy.set(true);
    this.error.set(undefined);
    this.api
      .moveFiles(this.workspaceId(), this.projectId(), { items: [...items] })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.moved.emit(result);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("project.files.move.failed")));
        },
      });
  }
}
