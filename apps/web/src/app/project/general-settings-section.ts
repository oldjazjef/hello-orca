import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, linkedSignal, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { Project } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { FormField } from "../ui/form-field";

/** Name and description of the project (owners and admins only). */
@Component({
  selector: "orca-general-settings",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormField],
  template: `
    <section class="stack" aria-labelledby="general-heading" data-testid="general-settings">
      <div>
        <h2 id="general-heading">{{ t("project.general.heading") }}</h2>
        <p class="hint">{{ t("project.general.description") }}</p>
      </div>
      <form class="card stack" (submit)="save($event)" novalidate>
        <orca-form-field [label]="t('project.general.nameLabel')" inputId="project-name" [error]="nameError()">
          <input
            id="project-name"
            autocomplete="off"
            maxlength="100"
            [value]="draftName()"
            (input)="onName($event)"
            [attr.aria-invalid]="nameError() !== null"
            [attr.aria-describedby]="nameError() === null ? null : 'project-name-error'"
            data-testid="general-name"
          />
        </orca-form-field>
        <orca-form-field [label]="t('project.general.descriptionLabel')" inputId="project-description">
          <textarea id="project-description" rows="3" maxlength="2000" [value]="draftDescription()" (input)="onDescription($event)" data-testid="general-description"></textarea>
        </orca-form-field>
        @if (error(); as message) {
          <p class="field-error" role="alert" data-testid="general-error">{{ message }}</p>
        }
        @if (saved()) {
          <p class="hint" role="status" data-testid="general-saved">{{ t("project.general.saved") }}</p>
        }
        <div class="actions">
          <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="general-save">
            {{ saving() ? t("project.general.saving") : t("project.general.save") }}
          </button>
        </div>
      </form>
    </section>
  `,
  styles: `
    .actions {
      display: flex;
      justify-content: flex-end;
    }
  `,
})
export class GeneralSettingsSection {
  protected readonly t = t;
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  /** Values from the loaded project. */
  readonly name = input.required<string>();
  readonly description = input.required<string>();
  readonly changed = output<Project>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly draftName = linkedSignal(() => this.name());
  protected readonly draftDescription = linkedSignal(() => this.description());
  protected readonly nameError = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);
  protected readonly error = signal<string | null>(null);

  protected onName(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.draftName.set(event.target.value);
      this.nameError.set(null);
      this.saved.set(false);
    }
  }

  protected onDescription(event: Event): void {
    if (event.target instanceof HTMLTextAreaElement) {
      this.draftDescription.set(event.target.value);
      this.saved.set(false);
    }
  }

  protected save(event: Event): void {
    event.preventDefault();
    if (this.saving()) {
      return;
    }
    const name = this.draftName().trim();
    if (name === "") {
      this.nameError.set(t("project.general.nameRequired"));
      return;
    }
    this.error.set(null);
    this.saved.set(false);
    this.saving.set(true);
    this.api
      .updateProject(this.workspaceId(), this.projectId(), { name, description: this.draftDescription().trim() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (project) => {
          this.saving.set(false);
          this.saved.set(true);
          this.changed.emit(project);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.error.set(apiErrorMessage(error, t("project.general.failed")));
        },
      });
  }
}
