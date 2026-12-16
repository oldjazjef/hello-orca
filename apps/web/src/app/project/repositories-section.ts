import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, type ValidatorFn } from "@angular/forms";
import { AddRepositoryRequest, DefaultBranch, type Repository } from "@orca/protocol";
import type { z } from "zod";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { FormField } from "../ui/form-field";

type RepositoryField = "alias" | "url" | "branch";

/**
 * Validator from a schema of `@orca/protocol` (the same check as on the server). The error names the field, so the
 * text follows the active language instead of the English text of the schema.
 */
function schemaValidator(schema: z.ZodType, field: RepositoryField): ValidatorFn {
  return (control: AbstractControl) => (schema.safeParse(control.value).success ? null : { field });
}

/**
 * Repositories of a project (FR-REPO-01/02): table of the assigned repositories and a form to add one.
 * The alias is used as the folder name in the runner. The check uses the same schemas as the server.
 * Only owners and admins may add and remove: the host clones with the Git credentials of its owner.
 */
@Component({
  selector: "orca-repositories-section",
  imports: [ReactiveFormsModule, FormField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack" aria-labelledby="repositories-heading">
      <div>
        <h2 id="repositories-heading">{{ t("project.repositories.heading") }}</h2>
        <p class="hint">{{ t("project.repositories.description") }}</p>
      </div>
      @if (actionError(); as message) {
        <p class="field-error" role="alert" data-testid="repo-action-error">{{ message }}</p>
      }
      @if (repositories().length === 0) {
        <p class="card card--dashed hint">{{ t("project.repositories.empty") }}</p>
      } @else {
        <div class="table-wrap">
          <table data-testid="repo-list">
            <thead>
              <tr>
                <th scope="col">{{ t("project.repositories.alias") }}</th>
                <th scope="col">{{ t("project.repositories.url") }}</th>
                <th scope="col">{{ t("project.repositories.branch") }}</th>
                <th scope="col"><span class="sr-only">{{ t("project.repositories.actions") }}</span></th>
              </tr>
            </thead>
            <tbody>
              @for (repository of repositories(); track repository.id) {
                <tr>
                  <td><code>{{ repository.alias }}</code></td>
                  <td class="url">{{ repository.url }}</td>
                  <td>{{ repository.defaultBranch }}</td>
                  <td class="end">
                    @if (canManage()) {
                      <button type="button" class="btn btn-sm" (click)="remove(repository)" [attr.aria-label]="t('project.repositories.removeLabel', { alias: repository.alias })">{{ t("project.repositories.remove") }}</button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }

      @if (!canManage()) {
        <p class="hint" data-testid="repo-readonly-hint">{{ t("project.repositories.readonlyHint") }}</p>
      } @else {
      <form class="card form" [formGroup]="form" (ngSubmit)="add()" novalidate>
        <h3>{{ t("project.repositories.addHeading") }}</h3>
        <div class="row">
          <orca-form-field [label]="t('project.repositories.alias')" inputId="repo-alias" [hint]="t('project.repositories.aliasHint')" [error]="error(form.controls.alias)">
            <input id="repo-alias" formControlName="alias" autocomplete="off" />
          </orca-form-field>
          <orca-form-field [label]="t('project.repositories.defaultBranch')" inputId="repo-branch" [error]="error(form.controls.defaultBranch)">
            <input id="repo-branch" formControlName="defaultBranch" autocomplete="off" />
          </orca-form-field>
        </div>
        <orca-form-field [label]="t('project.repositories.gitUrl')" inputId="repo-url" [hint]="t('project.repositories.gitUrlHint')" [error]="error(form.controls.url)">
          <input id="repo-url" formControlName="url" autocomplete="off" />
        </orca-form-field>
        @if (addError(); as message) {
          <p class="field-error" role="alert" data-testid="repo-error">{{ message }}</p>
        }
        <div class="save-bar">
          <button type="submit" class="btn btn-primary" [disabled]="adding()">{{ t("project.repositories.add") }}</button>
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
  protected readonly t = t;
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  /** The repositories when opened; after that the section maintains the list itself. */
  readonly initial = input<readonly Repository[]>([]);
  /** Owners and admins may add and remove repositories; for members the section shows only the list. */
  readonly canManage = input(true);

  protected readonly repositories = signal<readonly Repository[]>([]);
  protected readonly adding = signal(false);
  protected readonly addError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);

  // The same schemas as on the server (@orca/protocol) so client and server check alike.
  readonly form = inject(NonNullableFormBuilder).group({
    alias: ["", schemaValidator(AddRepositoryRequest.shape.alias, "alias")],
    url: ["", schemaValidator(AddRepositoryRequest.shape.url, "url")],
    defaultBranch: ["main", schemaValidator(DefaultBranch, "branch")],
  });

  ngOnInit(): void {
    this.repositories.set(this.initial());
  }

  /** The error of a control once it was touched; in the active language. */
  protected error(control: AbstractControl): string | null {
    const errors = control.errors;
    if (errors === null || !(control.touched || control.dirty)) {
      return null;
    }
    switch (errors["field"]) {
      case "alias":
        return t("project.repositories.errors.alias");
      case "url":
        return t("project.repositories.errors.url");
      case "branch":
        return t("project.repositories.errors.branch");
      default:
        return t("project.repositories.errors.invalid");
    }
  }

  add(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.adding()) {
      return;
    }
    const request = AddRepositoryRequest.safeParse(this.form.getRawValue());
    if (!request.success) {
      this.addError.set(t("project.repositories.checkInput"));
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
          this.addError.set(apiErrorMessage(error, t("project.repositories.addFailed")));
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
          this.actionError.set(apiErrorMessage(error, t("project.repositories.removeFailed")));
        },
      });
  }
}
