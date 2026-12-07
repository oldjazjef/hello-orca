import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { filePathProblem, type ProjectFile, type ProjectFileListResponse } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";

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
  template: `
    <section aria-labelledby="files-heading" data-testid="project-files">
      <h2 id="files-heading">Ablage</h2>
      <p class="hint">
        Gemeinsame Dateien des Projekts: Agents legen hier Entwürfe, Bilder und Zwischenergebnisse ab und lesen die Dateien der
        anderen. Du kannst ebenfalls Dateien hochladen.
      </p>

      <form class="upload" (submit)="$event.preventDefault(); upload(fileInput, folderInput)" data-testid="files-upload-form">
        <label for="files-folder">Ordner (optional)</label>
        <input #folderInput id="files-folder" autocomplete="off" placeholder="z. B. entwuerfe" data-testid="files-folder-input" />
        <label for="files-input">Datei</label>
        <input #fileInput id="files-input" type="file" multiple data-testid="files-input" />
        <button type="submit" [disabled]="busy()" data-testid="files-upload">Hochladen</button>
      </form>

      @if (error(); as message) {
        <p class="field-error" role="alert" data-testid="files-error">{{ message }}</p>
      }

      @if (list(); as current) {
        <p class="hint" data-testid="files-usage">{{ formatBytes(current.usedBytes) }} von {{ formatBytes(current.quotaBytes) }} belegt.</p>
        @if (current.files.length === 0) {
          <p data-testid="files-empty">Die Ablage ist noch leer.</p>
        } @else {
          <table class="table" data-testid="files-list">
            <thead>
              <tr><th>Datei</th><th>Grösse</th><th>Zuletzt von</th><th>Geändert</th><th></th></tr>
            </thead>
            <tbody>
              @for (file of current.files; track file.id) {
                <tr data-testid="files-row">
                  <td><a [href]="contentUrl(file)" target="_blank" rel="noopener">{{ file.path }}</a></td>
                  <td>{{ formatBytes(file.sizeBytes) }}</td>
                  <td>{{ authorOf(file) }}</td>
                  <td>{{ formatTime(file.updatedAt) }}</td>
                  <td class="actions">
                    <a [href]="contentUrl(file) + '?download=1'" download>Herunterladen</a>
                    <button type="button" class="link" (click)="remove(file)" [disabled]="busy()" [attr.aria-label]="'Löschen: ' + file.path">Löschen</button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        }
      } @else if (error() === undefined) {
        <p role="status">Ablage wird geladen …</p>
      }
    </section>
  `,
  styles: `
    .hint {
      color: #57606a;
    }
    .upload {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      align-items: center;
      margin: 0.75rem 0;
    }
    .actions {
      display: flex;
      gap: 0.75rem;
      white-space: nowrap;
    }
    .link {
      background: none;
      border: 0;
      padding: 0;
      color: #cf222e;
      cursor: pointer;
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
