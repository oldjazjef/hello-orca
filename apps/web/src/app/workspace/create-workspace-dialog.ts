import { ChangeDetectionStrategy, Component, DestroyRef, inject, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { Router } from "@angular/router";
import { CreateWorkspaceRequest } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { WorkspaceState } from "./workspace-state";

/** "Create workspace" dialog: creates the workspace and opens it. */
@Component({
  selector: "orca-create-workspace-dialog",
  imports: [ReactiveFormsModule, Dialog, FormField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-dialog [heading]="t('workspace.createWorkspace.heading')" (closed)="closed.emit()">
      <form class="form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <orca-form-field [label]="t('workspace.createWorkspace.name')" inputId="workspace-name" [error]="nameError()">
          <input id="workspace-name" formControlName="name" autocomplete="off" />
        </orca-form-field>
        @if (createError(); as message) {
          <p class="field-error" role="alert" data-testid="create-workspace-error">{{ message }}</p>
        }
        <div class="inline-actions actions">
          <button type="button" (click)="closed.emit()">{{ t("workspace.createWorkspace.cancel") }}</button>
          <button type="submit" class="btn btn-primary" [disabled]="creating()">{{ t("workspace.createWorkspace.submit") }}</button>
        </div>
      </form>
    </orca-dialog>
  `,
  styles: `
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class CreateWorkspaceDialog {
  protected readonly t = t;
  private readonly api = inject(ApiClient);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly workspaceState = inject(WorkspaceState);

  readonly closed = output();
  protected readonly form = inject(NonNullableFormBuilder).group({
    name: ["", zodValidator(CreateWorkspaceRequest.shape.name)],
  });
  protected readonly creating = signal(false);
  protected readonly createError = signal<string | null>(null);

  protected nameError(): string | null {
    return visibleError(this.form.controls.name);
  }

  protected submit(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.creating()) {
      return;
    }
    this.creating.set(true);
    this.createError.set(null);
    this.api
      .createWorkspace(this.form.getRawValue().name)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (workspace) => {
          this.workspaceState.add(workspace);
          this.closed.emit();
          void this.router.navigate(["/w", workspace.id]);
        },
        error: (error: unknown) => {
          this.creating.set(false);
          this.createError.set(apiErrorMessage(error, t("workspace.createWorkspace.failed")));
        },
      });
  }
}
