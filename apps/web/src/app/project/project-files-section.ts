import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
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
import { EmptyState } from "../ui/empty-state";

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

/**
 * Files of a project: shared files that agents (through their tools) and people put there. List with download,
 * upload into an optional folder and delete. Deliberately plain; the UI is going to be redesigned.
 */
@Component({
  selector: "orca-project-files",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState],
  template: `
    <section class="section" aria-labelledby="files-heading" data-testid="project-files">
      <div class="section-head">
        <div>
          <h2 id="files-heading">{{ t("project.files.heading") }}</h2>
          <p class="hint">{{ t("project.files.description") }}</p>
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
          <input #folderInput id="files-folder" autocomplete="off" [attr.placeholder]="t('project.files.folderPlaceholder')" data-testid="files-folder-input" />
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
          <div class="table-wrap">
            <table data-testid="files-list">
              <caption class="sr-only">{{ t("project.files.caption") }}</caption>
              <thead>
                <tr>
                  <th scope="col">{{ t("project.files.file") }}</th>
                  <th scope="col">{{ t("project.files.size") }}</th>
                  <th scope="col">{{ t("project.files.lastBy") }}</th>
                  <th scope="col">{{ t("project.files.changed") }}</th>
                  <th scope="col"><span class="sr-only">{{ t("project.files.actions") }}</span></th>
                </tr>
              </thead>
              <tbody>
                @for (file of current.files; track file.id) {
                  <tr data-testid="files-row">
                    <td class="path">
                      @if (folderOf(file.path); as folder) {
                        <span class="folder">{{ folder }}/</span>
                      }
                      <a [href]="contentUrl(file)" target="_blank" rel="noopener">{{ nameOf(file.path) }}</a>
                    </td>
                    <td class="num">{{ formatBytes(file.sizeBytes) }}</td>
                    <td>{{ authorOf(file) }}</td>
                    <td class="num">{{ formatTime(file.updatedAt) }}</td>
                    <td class="actions">
                      <a class="btn btn-sm" [href]="contentUrl(file) + '?download=1'" download>{{ t("project.files.download") }}</a>
                      <button type="button" class="btn btn-sm btn-ghost danger" (click)="remove(file)" [disabled]="busy()" [attr.aria-label]="t('project.files.removeLabel', { path: file.path })">
                        {{ t("project.files.remove") }}
                      </button>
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
    :host {
      display: block;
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
    .path {
      font-weight: 600;
      word-break: break-all;
    }
    .folder {
      color: var(--muted-foreground);
      font-weight: 400;
    }
    .num {
      color: var(--muted-foreground);
      white-space: nowrap;
    }
    .actions {
      display: flex;
      gap: calc(var(--spacing) * 2);
      justify-content: flex-end;
      white-space: nowrap;
    }
    .danger {
      color: var(--destructive);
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

  ngOnInit(): void {
    this.reload();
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
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("project.files.loadFailed")));
        },
      });
  }
}
