import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideCornerLeftUp, lucideFolder } from "@ng-icons/lucide";
import {
  FILE_PATH_MAX_DEPTH,
  FILE_PATH_MAX_LENGTH,
  FILE_SEGMENT_MAX_LENGTH,
  filePathProblem,
  type ProjectFile,
  type ProjectFileListResponse,
} from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { formatDateTime, formatNumber, t } from "../i18n/i18n";
import { isPreviewImage } from "../chat/composer-attachments";
import { EmptyState } from "../ui/empty-state";
import { ImageGallery } from "../ui/image-viewer";
import {
  type FilesEntry,
  type FilesLayout,
  flatEntries,
  folderCrumbs,
  folderEntries,
  folderExists,
  isFilesLayout,
  normalizeFolder,
  parentFolder,
} from "./file-tree";

/** Rows rendered at first and added each time the table is scrolled near its end. */
export const FILES_CHUNK = 60;
/** Distance from the end of the table (in pixels) at which the next rows are rendered. */
const LOAD_MORE_THRESHOLD_PX = 240;
const LAYOUT_STORAGE_KEY = "orca.files.layout";

function storedLayout(): FilesLayout {
  try {
    const value = typeof localStorage === "undefined" ? null : localStorage.getItem(LAYOUT_STORAGE_KEY);
    return isFilesLayout(value) ? value : "folders";
  } catch {
    return "folders";
  }
}

function storeLayout(layout: FilesLayout): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout);
  } catch {
    // Private modes may refuse storage; the choice then lasts for this page only.
  }
}

/** Human-readable size, e.g. "1.2 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value < 10 ? 1 : 0;
  return `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${units[unit] ?? "TB"}`;
}

/** Short date and time in the active language. */
export function formatTime(iso: string): string {
  return formatDateTime(iso, { dateStyle: "short", timeStyle: "short" });
}

// Control characters, backslash and slash are forbidden in a path segment (same rule as `filePathProblem`).
// eslint-disable-next-line no-control-regex
const FORBIDDEN_SEGMENT_CHARS = /[\u0000-\u001f\u007f/\\]/;

/**
 * Path problem in the active language, or `undefined` if the path is valid. The rules come from `filePathProblem` in
 * `@orca/protocol` (English only); this maps them to translated texts.
 */
export function localizedPathProblem(path: string): string | undefined {
  if (filePathProblem(path) === undefined) {
    return undefined;
  }
  if (path === "") {
    return t("project.files.pathProblem.empty");
  }
  if (path.length > FILE_PATH_MAX_LENGTH) {
    return t("project.files.pathProblem.tooLong", { max: FILE_PATH_MAX_LENGTH });
  }
  const segments = path.split("/");
  if (segments.length > FILE_PATH_MAX_DEPTH) {
    return t("project.files.pathProblem.tooDeep", { max: FILE_PATH_MAX_DEPTH });
  }
  for (const segment of segments) {
    if (segment === "") {
      return t("project.files.pathProblem.slashes");
    }
    if (segment === "." || segment === "..") {
      return t("project.files.pathProblem.dots");
    }
    if (segment.trim() !== segment) {
      return t("project.files.pathProblem.spaces");
    }
    if (segment.length > FILE_SEGMENT_MAX_LENGTH) {
      return t("project.files.pathProblem.segmentTooLong", { max: FILE_SEGMENT_MAX_LENGTH });
    }
    if (FORBIDDEN_SEGMENT_CHARS.test(segment)) {
      return t("project.files.pathProblem.forbidden");
    }
  }
  return filePathProblem(path);
}

function entryKey(entry: FilesEntry): string {
  return entry.kind === "folder" ? `folder:${entry.path}` : `file:${entry.file.id}`;
}

/** Name of the ZIP: the folder if exactly one is chosen, else `hello-orca-files`. */
export function archiveName(folders: readonly string[], openFolder: string): string {
  const only = folders.length === 1 ? folders[0] : undefined;
  const base = only === undefined ? "hello-orca-files" : only.slice(only.lastIndexOf("/") + 1);
  return `${base === "" ? openFolder || "hello-orca-files" : base}.zip`;
}

/** Lets the browser save `url` as `name` (an anchor with `download`). */
function saveBlobFromUrl(url: string, name: string): void {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

/**
 * Files of a project: shared files that agents (through their tools) and people put there. List with download,
 * upload into an optional folder and delete. Folder view (one level at a time, with breadcrumb) or flat list; the table
 * body scrolls and renders more rows on demand.
 */
@Component({
  selector: "orca-project-files",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, NgIcon, ImageGallery],
  providers: [provideIcons({ lucideFolder, lucideCornerLeftUp })],
  template: `
    <section class="section" aria-labelledby="files-heading" data-testid="project-files">
      <div class="section-head">
        <div>
          <h2 id="files-heading">{{ t("project.files.heading") }}</h2>
          <p class="hint description">{{ t("project.files.description") }}</p>
        </div>
        @if (list(); as current) {
          <div class="usage" data-testid="files-usage">
            <span class="hint">{{ t("project.files.usage", { used: formatBytes(current.usedBytes), total: formatBytes(current.quotaBytes) }) }}</span>
            <div class="meter" aria-hidden="true"><span [style.inline-size.%]="usagePercent(current)"></span></div>
          </div>
        }
      </div>

      <form class="upload card" (submit)="$event.preventDefault(); upload(fileInput, folderInput)" data-testid="files-upload-form">
        <label>
          {{ t("project.files.folder") }}
          <input
            #folderInput
            id="files-folder"
            autocomplete="off"
            [value]="uploadFolder()"
            [attr.placeholder]="t('project.files.folderPlaceholder')"
            data-testid="files-folder-input"
          />
        </label>
        <label>
          {{ t("project.files.files") }}
          <input #fileInput id="files-input" type="file" multiple data-testid="files-input" />
        </label>
        <button type="submit" class="btn btn-primary" [disabled]="busy()" data-testid="files-upload">{{ t("project.files.upload") }}</button>
      </form>

      @if (error(); as message) {
        <p class="field-error" role="alert" data-testid="files-error">{{ message }}</p>
      }

      @if (list(); as current) {
        @if (current.files.length === 0) {
          <orca-empty-state
            [heading]="t('project.files.emptyHeading')"
            [description]="t('project.files.emptyDescription')"
            data-testid="files-empty"
          />
        } @else {
          <div class="toolbar">
            <div class="layout-switch" role="group" [attr.aria-label]="t('project.files.layout.label')">
              <button type="button" class="btn btn-sm" [class.on]="layout() === 'folders'" [attr.aria-pressed]="layout() === 'folders'" (click)="setLayout('folders')" data-testid="files-layout-folders">
                {{ t("project.files.layout.folders") }}
              </button>
              <button type="button" class="btn btn-sm" [class.on]="layout() === 'flat'" [attr.aria-pressed]="layout() === 'flat'" (click)="setLayout('flat')" data-testid="files-layout-flat">
                {{ t("project.files.layout.flat") }}
              </button>
            </div>
            @if (layout() === "folders") {
              <nav class="crumbs" [attr.aria-label]="t('project.files.layout.crumbsLabel')" data-testid="files-crumbs">
                <button type="button" class="crumb" [attr.aria-current]="folder() === '' ? 'location' : null" (click)="openFolder('')">{{ t("project.files.layout.root") }}</button>
                @for (crumb of crumbs(); track crumb.path) {
                  <span class="sep" aria-hidden="true">/</span>
                  <button type="button" class="crumb" [attr.aria-current]="crumb.path === folder() ? 'location' : null" (click)="openFolder(crumb.path)">{{ crumb.name }}</button>
                }
              </nav>
            }
            <span class="hint count" role="status" data-testid="files-count">{{ countLabel() }}</span>
          </div>

          @if (selectedCount() > 0) {
            <div class="selection-bar" role="toolbar" [attr.aria-label]="t('project.files.select.barLabel')" data-testid="files-selection-bar">
              <span class="selected-count" role="status" data-testid="files-selected-count">{{ t("project.files.select.count", { count: formatNumber(selectedCount()) }) }}</span>
              <button type="button" class="btn btn-sm btn-primary" [disabled]="busy()" (click)="downloadSelection()" data-testid="files-download-selection">
                {{ selectionIsSingleFile() ? t("project.files.select.download") : t("project.files.select.downloadZip") }}
              </button>
              <button type="button" class="btn btn-sm btn-ghost" (click)="clearSelection()" data-testid="files-clear-selection">{{ t("project.files.select.clear") }}</button>
            </div>
          }

          <div class="table-wrap scroller" (scroll)="onScroll($event)" data-testid="files-scroller">
            <table orcaImageGallery data-testid="files-list">
              <caption class="sr-only">{{ t("project.files.caption") }}</caption>
              <thead>
                <tr>
                  <th scope="col" class="check">
                    <input
                      type="checkbox"
                      [checked]="allSelected()"
                      [indeterminate]="someSelected()"
                      [disabled]="entries().length === 0"
                      [attr.aria-label]="t('project.files.select.all')"
                      (change)="toggleAll()"
                      data-testid="files-select-all"
                    />
                  </th>
                  <th scope="col">{{ t("project.files.file") }}</th>
                  <th scope="col">{{ t("project.files.size") }}</th>
                  <th scope="col" class="wide-only">{{ t("project.files.lastBy") }}</th>
                  <th scope="col" class="wide-only">{{ t("project.files.changed") }}</th>
                  <th scope="col"><span class="sr-only">{{ t("project.files.actions") }}</span></th>
                </tr>
              </thead>
              <tbody>
                @if (layout() === "folders" && folder() !== "") {
                  <tr class="folder-row" data-testid="files-up">
                    <td></td>
                    <td class="path" colspan="5">
                      <button type="button" class="link" (click)="openFolder(parentOf(folder()))">
                        <ng-icon class="icon" name="lucideCornerLeftUp" aria-hidden="true" />{{ t("project.files.layout.up") }}
                      </button>
                    </td>
                  </tr>
                }
                @for (entry of visibleEntries(); track entryKey(entry)) {
                  @if (entry.kind === "folder") {
                    <tr class="folder-row" [class.selected]="isSelected(entry)" data-testid="files-folder-row">
                      <td class="check">
                        <input type="checkbox" [checked]="isSelected(entry)" [attr.aria-label]="t('project.files.select.row', { name: entry.name })" (change)="toggle(entry)" data-testid="files-select-row" />
                      </td>
                      <td class="path">
                        <button type="button" class="link" (click)="openFolder(entry.path)" [attr.aria-label]="t('project.files.layout.openFolder', { name: entry.name })">
                          <ng-icon class="icon folder-icon" name="lucideFolder" aria-hidden="true" />{{ entry.name }}
                        </button>
                      </td>
                      <td class="num">{{ formatBytes(entry.sizeBytes) }}</td>
                      <td class="hint wide-only">{{ fileCountLabel(entry.fileCount) }}</td>
                      <td class="num wide-only">{{ formatTime(entry.updatedAt) }}</td>
                      <td></td>
                    </tr>
                  } @else {
                    <tr [class.selected]="isSelected(entry)" data-testid="files-row">
                      <td class="check">
                        <input type="checkbox" [checked]="isSelected(entry)" [attr.aria-label]="t('project.files.select.row', { name: entry.file.path })" (change)="toggle(entry)" data-testid="files-select-row" />
                      </td>
                      <td class="path">
                        @if (layout() === "flat") {
                          @if (folderOf(entry.file.path); as parent) {
                            <span class="folder">{{ parent }}/</span>
                          }
                        }
                        <a [href]="contentUrl(entry.file)" target="_blank" rel="noopener" [attr.data-viewer-image]="isImage(entry.file) ? entry.file.path : null">{{ nameOf(entry.file.path) }}</a>
                      </td>
                      <td class="num">{{ formatBytes(entry.file.sizeBytes) }}</td>
                      <td class="wide-only">{{ authorOf(entry.file) }}</td>
                      <td class="num wide-only">{{ formatTime(entry.file.updatedAt) }}</td>
                      <td class="actions">
                        <div class="actions-inner">
                        <a class="btn btn-sm" [href]="contentUrl(entry.file) + '?download=1'" download>{{ t("project.files.download") }}</a>
                        <button
                          type="button"
                          class="btn btn-sm btn-ghost danger"
                          (click)="remove(entry.file)"
                          [disabled]="busy()"
                          [attr.aria-label]="t('project.files.removeLabel', { path: entry.file.path })"
                        >
                          {{ t("project.files.remove") }}
                        </button>
                        </div>
                      </td>
                    </tr>
                  }
                }
                @if (hasMore()) {
                  <tr class="more-row" data-testid="files-more">
                    <td colspan="6">
                      <button type="button" class="btn btn-sm btn-ghost" (click)="showMore()">{{ t("project.files.showMore") }}</button>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      } @else if (error() === undefined) {
        <p class="hint" role="status">{{ t("project.files.loading") }}</p>
      }
    </section>
  `,
  styles: `
    /* Fills the files view: heading, upload and toolbar stay put, only the table body scrolls. */
    :host {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-block-size: 0;
    }
    .section {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-block-size: 0;
      padding-block-end: calc(var(--spacing) * 6);
    }
    .section > * {
      flex: none;
    }
    .usage {
      display: grid;
      gap: calc(var(--spacing) * 1);
      min-inline-size: 12rem;
    }
    .upload {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 4);
      align-items: flex-end;
      padding: calc(var(--spacing) * 4);
    }
    .upload label {
      display: grid;
      gap: calc(var(--spacing) * 1);
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 3);
    }
    .layout-switch {
      display: inline-flex;
      gap: 0;
    }
    .layout-switch .btn {
      border-radius: 0;
    }
    .layout-switch .btn:first-child {
      border-start-start-radius: var(--control-radius);
      border-end-start-radius: var(--control-radius);
    }
    .layout-switch .btn:last-child {
      border-start-end-radius: var(--control-radius);
      border-end-end-radius: var(--control-radius);
      margin-inline-start: calc(var(--border-width) * -1);
    }
    .layout-switch .btn.on {
      background: var(--primary);
      border-color: var(--primary);
      color: var(--primary-foreground);
    }
    .crumbs {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 1);
      min-inline-size: 0;
    }
    .crumb {
      border: 0;
      background: transparent;
      padding: calc(var(--spacing) * 1);
      border-radius: var(--control-radius);
      color: var(--primary);
      font: inherit;
      font-size: var(--text-sm);
      cursor: pointer;
    }
    .crumb[aria-current] {
      color: var(--foreground);
      font-weight: 600;
    }
    .crumb:hover {
      background: var(--muted);
    }
    .sep {
      color: var(--muted-foreground);
    }
    .count {
      margin-inline-start: auto;
    }
    .section > .scroller {
      flex: 1 1 0;
      min-block-size: 12rem;
      overflow: auto;
    }
    thead th {
      position: sticky;
      inset-block-start: 0;
      z-index: 1;
      background: var(--card);
    }
    .path {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .folder {
      color: var(--muted-foreground);
      font-weight: 400;
    }
    .link {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      border: 0;
      background: transparent;
      padding: 0;
      color: var(--foreground);
      font: inherit;
      font-weight: 600;
      text-align: start;
      cursor: pointer;
    }
    .link:hover {
      color: var(--primary);
      text-decoration: underline;
    }
    .folder-row:hover td {
      background: var(--muted);
    }
    .icon {
      flex: none;
      font-size: 1.1rem;
      color: var(--muted-foreground);
    }
    .folder-icon {
      color: var(--primary);
    }
    .num {
      color: var(--muted-foreground);
      white-space: nowrap;
    }
    .actions {
      inline-size: 1%;
    }
    .actions-inner {
      display: flex;
      gap: calc(var(--spacing) * 2);
      justify-content: flex-end;
      white-space: nowrap;
    }
    .check {
      inline-size: 1%;
      padding-inline-end: 0;
    }
    .selection-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--muted);
    }
    .selected-count {
      font-weight: 600;
      margin-inline-end: auto;
    }
    tr.selected td {
      background: var(--muted);
    }
    .more-row td {
      text-align: center;
    }
    .danger {
      color: var(--destructive);
    }
    /* Small screens: less above the table so it keeps most of the height; fewer columns. */
    @media (max-width: 48rem) {
      .description,
      .wide-only {
        display: none;
      }
      .upload {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: calc(var(--spacing) * 2);
        padding: calc(var(--spacing) * 3);
      }
      .upload label:nth-of-type(2) {
        grid-column: 1 / -1;
        grid-row: 2;
      }
      .upload input {
        min-inline-size: 0;
        inline-size: 100%;
      }
      .upload .btn {
        grid-column: 2;
        grid-row: 1;
        align-self: end;
      }
      .path {
        inline-size: 100%;
        min-inline-size: 9rem;
      }
      .section > .scroller {
        min-block-size: 10rem;
      }
    }
  `,
})
export class ProjectFilesSection implements OnInit {
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly t = t;
  protected readonly list = signal<ProjectFileListResponse | undefined>(undefined);
  protected readonly error = signal<string | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly formatBytes = formatBytes;
  protected readonly formatTime = formatTime;
  protected readonly parentOf = parentFolder;

  /** Folder view or flat list; remembered in the browser. */
  protected readonly layout = signal<FilesLayout>(storedLayout());
  /** Open folder in the folder view (`""` = top level). */
  protected readonly folder = signal("");
  /** How many rows are rendered; grows by {@link FILES_CHUNK} when the table is scrolled near its end. */
  protected readonly visibleCount = signal(FILES_CHUNK);
  /** Selected rows: `file:<id>` or `folder:<path>`. A folder stands for everything below it. */
  protected readonly selection = signal<ReadonlySet<string>>(new Set());
  protected readonly formatNumber = formatNumber;

  protected readonly crumbs = computed(() => folderCrumbs(this.folder()));
  protected readonly entries = computed<readonly FilesEntry[]>(() => {
    const files = this.list()?.files ?? [];
    return this.layout() === "flat" ? flatEntries(files) : folderEntries(files, this.folder());
  });
  protected readonly visibleEntries = computed(() => this.entries().slice(0, this.visibleCount()));
  protected readonly hasMore = computed(() => this.visibleCount() < this.entries().length);
  /** Folder the upload goes to by default: the open folder in the folder view. */
  protected readonly uploadFolder = computed(() => (this.layout() === "folders" ? this.folder() : ""));
  protected readonly countLabel = computed(() => {
    const files = this.entries().filter((entry) => entry.kind === "file").length;
    const folders = this.entries().length - files;
    const fileText = this.fileCountLabel(files);
    return folders === 0 ? fileText : t("project.files.layout.counts", { folders: this.folderCountLabel(folders), files: fileText });
  });

  protected readonly selectedCount = computed(() => this.selection().size);
  protected readonly allSelected = computed(() => this.entries().length > 0 && this.entries().every((entry) => this.selection().has(entryKey(entry))));
  protected readonly someSelected = computed(() => this.selection().size > 0 && !this.allSelected());
  /** Exactly one file and no folder: downloaded as it is, without a ZIP. */
  protected readonly selectionIsSingleFile = computed(() => this.selectedFile() !== undefined);

  ngOnInit(): void {
    this.reload();
  }

  protected setLayout(layout: FilesLayout): void {
    this.layout.set(layout);
    this.visibleCount.set(FILES_CHUNK);
    this.clearSelection();
    storeLayout(layout);
  }

  protected openFolder(folder: string): void {
    this.folder.set(normalizeFolder(folder));
    this.visibleCount.set(FILES_CHUNK);
    this.clearSelection();
    this.error.set(undefined);
  }

  protected entryKey = entryKey;

  protected isSelected(entry: FilesEntry): boolean {
    return this.selection().has(entryKey(entry));
  }

  protected toggle(entry: FilesEntry): void {
    const key = entryKey(entry);
    this.selection.update((current) => {
      const next = new Set(current);
      if (!next.delete(key)) {
        next.add(key);
      }
      return next;
    });
  }

  /** Selects every row of the current view (all folders and files of the open level, or all files when flat), or clears. */
  protected toggleAll(): void {
    this.selection.set(this.allSelected() ? new Set() : new Set(this.entries().map(entryKey)));
  }

  protected clearSelection(): void {
    this.selection.set(new Set());
  }

  private selectedFile(): ProjectFile | undefined {
    const keys = [...this.selection()];
    const [only] = keys;
    if (keys.length !== 1 || only === undefined || only.startsWith("folder:")) {
      return undefined;
    }
    return this.list()?.files.find((file) => `file:${file.id}` === only);
  }

  /** One file is downloaded directly; anything else comes as a ZIP that the server builds from the selection. */
  protected downloadSelection(): void {
    const single = this.selectedFile();
    if (single !== undefined) {
      saveBlobFromUrl(`${this.contentUrl(single)}?download=1`, this.nameOf(single.path));
      return;
    }
    const keys = [...this.selection()];
    const fileIds = keys.filter((key) => key.startsWith("file:")).map((key) => key.slice("file:".length));
    const folders = keys.filter((key) => key.startsWith("folder:")).map((key) => key.slice("folder:".length));
    this.error.set(undefined);
    this.busy.set(true);
    this.api
      .downloadFilesArchive(this.workspaceId(), this.projectId(), { fileIds, folders })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (blob) => {
          this.busy.set(false);
          const url = URL.createObjectURL(blob);
          saveBlobFromUrl(url, archiveName(folders, this.folder()));
          setTimeout(() => {
            URL.revokeObjectURL(url);
          }, 10_000);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("project.files.select.downloadFailed")));
        },
      });
  }

  /** Renders the next rows once the table is scrolled close to its end. */
  protected onScroll(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !this.hasMore()) {
      return;
    }
    if (target.scrollTop + target.clientHeight >= target.scrollHeight - LOAD_MORE_THRESHOLD_PX) {
      this.showMore();
    }
  }

  protected showMore(): void {
    this.visibleCount.update((count) => count + FILES_CHUNK);
  }

  protected fileCountLabel(count: number): string {
    return count === 1 ? t("project.files.layout.files.one", { count }) : t("project.files.layout.files.other", { count: formatNumber(count) });
  }

  private folderCountLabel(count: number): string {
    return count === 1 ? t("project.files.layout.folderCount.one", { count }) : t("project.files.layout.folderCount.other", { count: formatNumber(count) });
  }

  /** Images open in the full-screen viewer, where the other images of the list can be browsed. */
  protected isImage(file: ProjectFile): boolean {
    return isPreviewImage(file.mimeType);
  }

  protected contentUrl(file: ProjectFile): string {
    return `${this.api.filesPath(this.workspaceId(), this.projectId())}/${file.id}/content`;
  }

  protected folderOf(path: string): string {
    const slash = path.lastIndexOf("/");
    return slash === -1 ? "" : path.slice(0, slash);
  }

  protected nameOf(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1);
  }

  protected usagePercent(list: ProjectFileListResponse): number {
    return list.quotaBytes === 0 ? 0 : Math.min(100, Math.max(list.usedBytes > 0 ? 1 : 0, (list.usedBytes / list.quotaBytes) * 100));
  }

  protected authorOf(file: ProjectFile): string {
    return file.updatedBy.kind === "agent" ? `${file.updatedBy.name} (#${String(file.updatedBy.jobNumber)})` : file.updatedBy.name;
  }

  protected upload(fileInput: HTMLInputElement, folderInput: HTMLInputElement): void {
    const files = Array.from(fileInput.files ?? []);
    if (files.length === 0) {
      this.error.set(t("project.files.chooseFirst"));
      return;
    }
    const folder = folderInput.value.trim().replace(/^\/+|\/+$/g, "");
    const paths = files.map((file) => (folder === "" ? file.name : `${folder}/${file.name}`));
    const problem = paths.map(localizedPathProblem).find((entry) => entry !== undefined);
    if (problem !== undefined) {
      this.error.set(problem);
      return;
    }
    const max = this.list()?.fileMaxBytes;
    const tooLarge = max === undefined ? undefined : files.find((file) => file.size > max);
    if (tooLarge !== undefined && max !== undefined) {
      this.error.set(t("project.files.tooLarge", { name: tooLarge.name, max: formatBytes(max) }));
      return;
    }
    this.error.set(undefined);
    this.busy.set(true);
    this.uploadNext(files, paths, 0, () => {
      fileInput.value = "";
    });
  }

  protected remove(file: ProjectFile): void {
    this.busy.set(true);
    this.api
      .removeFile(this.workspaceId(), this.projectId(), file.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.reload();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("project.files.removeFailed")));
        },
      });
  }

  private uploadNext(files: readonly File[], paths: readonly string[], index: number, done: () => void): void {
    const file = files[index];
    const path = paths[index];
    if (file === undefined || path === undefined) {
      this.busy.set(false);
      done();
      this.reload();
      return;
    }
    this.api
      .uploadFile(this.workspaceId(), this.projectId(), path, file)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.uploadNext(files, paths, index + 1, done);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("project.files.uploadFailed", { path })));
          this.reload();
        },
      });
  }

  private reload(): void {
    this.api
      .listFiles(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => {
          this.list.set(list);
          const ids = new Set(list.files.map((file) => `file:${file.id}`));
          this.selection.update((current) => new Set([...current].filter((key) => key.startsWith("folder:") || ids.has(key))));
          // A folder whose last file was deleted is gone: go up to the nearest one that still exists.
          let folder = this.folder();
          while (!folderExists(list.files, folder)) {
            folder = parentFolder(folder);
          }
          this.folder.set(folder);
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("project.files.loadFailed")));
        },
      });
  }
}
