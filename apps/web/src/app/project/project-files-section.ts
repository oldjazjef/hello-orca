import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { filePathProblem, type ProjectFile, type ProjectFileListResponse } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { EmptyState } from "../ui/empty-state";

/** Grösse lesbar, z. B. «1.2 MB». */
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
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit] ?? "TB"}`;
}

/** Zeitpunkt kurz, z. B. «07.12.2026, 16:40». */
export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("de-CH", { dateStyle: "short", timeStyle: "short" });
}

/**
 * Ablage eines Projekts: gemeinsame Dateien, die Agents (über ihre Werkzeuge) und Menschen ablegen. Liste mit Download,
 * Upload in einen optionalen Ordner und Löschen. Bewusst schlicht gehalten, die Oberfläche wird neu gestaltet.
 */
@Component({
  selector: "orca-project-files",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState],
  template: `
    <section class="section" aria-labelledby="files-heading" data-testid="project-files">
      <div class="section-head">
        <div>
          <h2 id="files-heading">Ablage</h2>
          <p class="hint">
            Gemeinsame Dateien des Projekts: Agents legen hier Entwürfe, Bilder und Zwischenergebnisse ab und lesen die Dateien
            der anderen. Sie können ebenfalls Dateien hochladen.
          </p>
        </div>
        @if (list(); as current) {
          <div class="usage" data-testid="files-usage">
            <span class="hint">{{ formatBytes(current.usedBytes) }} von {{ formatBytes(current.quotaBytes) }} belegt</span>
            <div class="meter" aria-hidden="true"><span [style.inline-size.%]="usagePercent(current)"></span></div>
          </div>
        }
      </div>

      <form class="upload card" (submit)="$event.preventDefault(); upload(fileInput, folderInput)" data-testid="files-upload-form">
        <label>
          Ordner (optional)
          <input #folderInput id="files-folder" autocomplete="off" placeholder="z. B. entwuerfe" data-testid="files-folder-input" />
        </label>
        <label>
          Dateien
          <input #fileInput id="files-input" type="file" multiple data-testid="files-input" />
        </label>
        <button type="submit" class="btn btn-primary" [disabled]="busy()" data-testid="files-upload">Hochladen</button>
      </form>

      @if (error(); as message) {
        <p class="field-error" role="alert" data-testid="files-error">{{ message }}</p>
      }

      @if (list(); as current) {
        @if (current.files.length === 0) {
          <orca-empty-state
            heading="Die Ablage ist noch leer"
            description="Agents legen Dateien mit dem Werkzeug write_file ab. Sie können oben auch selbst Dateien hochladen."
            data-testid="files-empty"
          />
        } @else {
          <div class="table-wrap">
            <table data-testid="files-list">
              <caption class="sr-only">Dateien der Ablage</caption>
              <thead>
                <tr>
                  <th scope="col">Datei</th>
                  <th scope="col">Grösse</th>
                  <th scope="col">Zuletzt von</th>
                  <th scope="col">Geändert</th>
                  <th scope="col"><span class="sr-only">Aktionen</span></th>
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
                      <a class="btn btn-sm" [href]="contentUrl(file) + '?download=1'" download>Herunterladen</a>
                      <button type="button" class="btn btn-sm btn-ghost danger" (click)="remove(file)" [disabled]="busy()" [attr.aria-label]="'Löschen: ' + file.path">
                        Löschen
                      </button>
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      } @else if (error() === undefined) {
        <p class="hint" role="status">Ablage wird geladen …</p>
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
      this.error.set("Bitte zuerst eine Datei wählen.");
      return;
    }
    const folder = folderInput.value.trim().replace(/^\/+|\/+$/g, "");
    const paths = files.map((file) => (folder === "" ? file.name : `${folder}/${file.name}`));
    const problem = paths.map(filePathProblem).find((entry) => entry !== undefined);
    if (problem !== undefined) {
      this.error.set(problem);
      return;
    }
    const max = this.list()?.fileMaxBytes;
    const tooLarge = max === undefined ? undefined : files.find((file) => file.size > max);
    if (tooLarge !== undefined && max !== undefined) {
      this.error.set(`«${tooLarge.name}» ist zu gross (höchstens ${formatBytes(max)}).`);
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
          this.error.set(apiErrorMessage(error, "Die Datei konnte nicht gelöscht werden."));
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
          this.error.set(apiErrorMessage(error, `«${path}» konnte nicht hochgeladen werden.`));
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
          this.error.set(apiErrorMessage(error, "Die Ablage konnte nicht geladen werden."));
        },
      });
  }
}
