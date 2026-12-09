import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type AbstractControl, NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { AddRepositoryRequest, DefaultBranch, type Repository } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { FormField } from "../ui/form-field";

/**
 * Repositories eines Projekts (FR-REPO-01/02): Tabelle der zugeordneten Repositories und Formular zum Hinzufügen.
 * Der Alias wird im Runner als Ordnername verwendet. Die Prüfung nutzt dieselben Schemas wie der Server.
 * Hinzufügen und Entfernen dürfen nur Owner und Admins: Der Host klont mit den Git-Zugangsdaten seines Besitzers.
 */
@Component({
  selector: "orca-repositories-section",
  imports: [ReactiveFormsModule, FormField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack" aria-labelledby="repositories-heading">
      <div>
        <h2 id="repositories-heading">Repositories</h2>
        <p class="hint">Die Code-Repositories, an denen die Agents dieses Projekts arbeiten.</p>
      </div>
      @if (actionError(); as message) {
        <p class="field-error" role="alert" data-testid="repo-action-error">{{ message }}</p>
      }
      @if (repositories().length === 0) {
        <p class="card card--dashed hint">Diesem Projekt ist noch kein Repository zugeordnet.</p>
      } @else {
        <div class="table-wrap">
          <table data-testid="repo-list">
            <thead>
              <tr><th scope="col">Alias</th><th scope="col">URL</th><th scope="col">Branch</th><th scope="col"><span class="sr-only">Aktionen</span></th></tr>
            </thead>
            <tbody>
              @for (repository of repositories(); track repository.id) {
                <tr>
                  <td><code>{{ repository.alias }}</code></td>
                  <td class="url">{{ repository.url }}</td>
                  <td>{{ repository.defaultBranch }}</td>
                  <td class="end">
                    @if (canManage()) {
                      <button type="button" class="btn btn-sm" (click)="remove(repository)" [attr.aria-label]="repository.alias + ' entfernen'">Entfernen</button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }

      @if (!canManage()) {
        <p class="hint" data-testid="repo-readonly-hint">Repositories können nur Owner und Admins hinzufügen oder entfernen.</p>
      } @else {
      <form class="card form" [formGroup]="form" (ngSubmit)="add()" novalidate>
        <h3>Repository hinzufügen</h3>
        <div class="row">
          <orca-form-field label="Alias" inputId="repo-alias" hint="Dient im Runner als Ordnername, z. B. game-client. Nur Kleinbuchstaben, Ziffern und Bindestriche." [error]="error(form.controls.alias)">
            <input id="repo-alias" formControlName="alias" autocomplete="off" />
          </orca-form-field>
          <orca-form-field label="Default-Branch" inputId="repo-branch" [error]="error(form.controls.defaultBranch)">
            <input id="repo-branch" formControlName="defaultBranch" autocomplete="off" />
          </orca-form-field>
        </div>
        <orca-form-field label="Git-URL" inputId="repo-url" hint="https://… oder git@host:pfad/repo.git. Keine Zugangsdaten in der URL eingeben." [error]="error(form.controls.url)">
          <input id="repo-url" formControlName="url" autocomplete="off" />
        </orca-form-field>
        @if (addError(); as message) {
          <p class="field-error" role="alert" data-testid="repo-error">{{ message }}</p>
        }
        <div class="save-bar">
          <button type="submit" class="btn btn-primary" [disabled]="adding()">Repository hinzufügen</button>
        </div>
      </form>
      }
    </section>
  `,
  styles: `
    .row {
      display: grid;
      grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
      gap: var(--stack-gap);
      align-items: start;
    }
    .url {
      overflow-wrap: anywhere;
    }
    .end {
      text-align: end;
    }
    @media (max-width: 40rem) {
      .row {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `,
})
export class RepositoriesSection implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  /** Die Repositories beim Öffnen; danach pflegt der Abschnitt die Liste selbst. */
  readonly initial = input<readonly Repository[]>([]);
  /** Owner und Admins dürfen Repositories hinzufügen und entfernen; für Members zeigt der Abschnitt nur die Liste. */
  readonly canManage = input(true);

  protected readonly repositories = signal<readonly Repository[]>([]);
  protected readonly adding = signal(false);
  protected readonly addError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);

  // Dieselben Schemas wie auf dem Server (@orca/protocol), damit Client und Server gleich prüfen.
  readonly form = inject(NonNullableFormBuilder).group({
    alias: ["", zodValidator(AddRepositoryRequest.shape.alias)],
    url: ["", zodValidator(AddRepositoryRequest.shape.url)],
    defaultBranch: ["main", zodValidator(DefaultBranch)],
  });

  ngOnInit(): void {
    this.repositories.set(this.initial());
  }

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
  }

  add(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.adding()) {
      return;
    }
    const request = AddRepositoryRequest.safeParse(this.form.getRawValue());
    if (!request.success) {
      this.addError.set("Bitte die Angaben prüfen.");
      return;
    }
    this.adding.set(true);
    this.addError.set(null);
    this.api
      .addRepository(this.workspaceId(), this.projectId(), request.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (repository) => {
          this.adding.set(false);
          this.form.reset();
          this.repositories.update((current) => [...current, repository].sort((a, b) => a.alias.localeCompare(b.alias)));
        },
        error: (error: unknown) => {
          this.adding.set(false);
          this.addError.set(apiErrorMessage(error, "Das Repository konnte nicht hinzugefügt werden."));
        },
      });
  }

  protected remove(repository: Repository): void {
    this.actionError.set(null);
    this.api
      .removeRepository(this.workspaceId(), repository.projectId, repository.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.repositories.update((current) => current.filter((r) => r.id !== repository.id));
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, "Das Repository konnte nicht entfernt werden."));
        },
      });
  }
}
