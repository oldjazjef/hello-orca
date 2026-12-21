import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { CreateProjectRequest, type Project } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { t } from "../i18n/i18n";
import { KnowledgeStarterDialog } from "../knowledge/knowledge-starter-dialog";
import { Dialog } from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { WorkspaceState } from "./workspace-state";

/** "New project" dialog (FR-PRJ-01): name and description; the new project then appears in the sidebar and the overview. */
@Component({
  selector: "orca-create-project-dialog",
  imports: [ReactiveFormsModule, Dialog, FormField, KnowledgeStarterDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (created(); as project) {
      <orca-knowledge-starter-dialog [workspaceId]="workspaceId()" [projectId]="project.id" [closeOnEmpty]="true" (closed)="closed.emit()" />
    } @else {
    <orca-dialog [heading]="t('workspace.createProject.heading')" (closed)="closed.emit()">
      <form class="form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <orca-form-field [label]="t('workspace.createProject.name')" inputId="project-name" [error]="error(form.controls.name)">
          <input id="project-name" formControlName="name" autocomplete="off" />
        </orca-form-field>
        <orca-form-field [label]="t('workspace.createProject.description')" inputId="project-description" [error]="error(form.controls.description)">
          <textarea id="project-description" rows="3" formControlName="description"></textarea>
        </orca-form-field>
        @if (createError(); as message) {
          <p class="field-error" role="alert" data-testid="project-error">{{ message }}</p>
        }
        <div class="inline-actions actions">
          <button type="button" (click)="closed.emit()">{{ t("workspace.createProject.cancel") }}</button>
          <button type="submit" class="btn btn-primary" [disabled]="creating()">{{ t("workspace.createProject.submit") }}</button>
        </div>
      </form>
    </orca-dialog>
    }
  `,
  styles: `
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class CreateProjectDialog {
  protected readonly t = t;
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly workspaceState = inject(WorkspaceState);

  readonly workspaceId = input.required<string>();
  readonly closed = output();
  protected readonly creating = signal(false);
  /** The new project: its dialog then offers knowledge from similar projects (closes itself when there is none). */
  protected readonly created = signal<Project | null>(null);
  protected readonly createError = signal<string | null>(null);
  protected readonly form = inject(NonNullableFormBuilder).group({
    name: ["", zodValidator(CreateProjectRequest.shape.name)],
    description: ["", zodValidator(CreateProjectRequest.shape.description)],
  });

  protected error(control: Parameters<typeof visibleError>[0]): string | null {
    return visibleError(control);
  }

  protected submit(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.creating()) {
      return;
    }
    this.creating.set(true);
    this.createError.set(null);
    this.api
      .createProject(this.workspaceId(), this.form.getRawValue())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (project) => {
          this.workspaceState.addProject(project);
          this.created.set(project);
        },
        error: (error: unknown) => {
          this.creating.set(false);
          this.createError.set(apiErrorMessage(error, t("workspace.createProject.failed")));
        },
      });
  }
}
