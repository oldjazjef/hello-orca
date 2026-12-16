import { ChangeDetectionStrategy, Component, DestroyRef, inject, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { ChangePasswordRequest } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { visibleError, zodValidator } from "./zod-validator";

/** "Change password" dialog from the user menu. All other sessions of the account are ended. */
@Component({
  selector: "orca-change-password-dialog",
  imports: [ReactiveFormsModule, Dialog, FormField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-dialog [heading]="t('auth.passwordDialog.heading')" (closed)="closed.emit()">
      @if (done()) {
        <p role="status" data-testid="password-changed">{{ t("auth.passwordDialog.done") }}</p>
        <div class="inline-actions actions">
          <button type="button" class="btn btn-primary" (click)="closed.emit()">{{ t("auth.passwordDialog.close") }}</button>
        </div>
      } @else {
        <form class="form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
          <orca-form-field [label]="t('auth.passwordDialog.currentPassword')" inputId="current-password" [error]="currentError()">
            <input id="current-password" type="password" autocomplete="current-password" formControlName="currentPassword" />
          </orca-form-field>
          <orca-form-field [label]="t('auth.passwordDialog.newPassword')" inputId="new-password" [error]="newError()" [hint]="t('auth.passwordDialog.newPasswordHint')">
            <input id="new-password" type="password" autocomplete="new-password" formControlName="newPassword" />
          </orca-form-field>
          @if (error(); as message) {
            <p class="field-error" role="alert" data-testid="password-error">{{ message }}</p>
          }
          <div class="inline-actions actions">
            <button type="button" (click)="closed.emit()">{{ t("auth.passwordDialog.cancel") }}</button>
            <button type="submit" class="btn btn-primary" [disabled]="submitting()">{{ t("auth.passwordDialog.submit") }}</button>
          </div>
        </form>
      }
    </orca-dialog>
  `,
  styles: `
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class ChangePasswordDialog {
  protected readonly t = t;
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  readonly closed = output();
  protected readonly form = inject(NonNullableFormBuilder).group({
    currentPassword: ["", zodValidator(ChangePasswordRequest.shape.currentPassword)],
    newPassword: ["", zodValidator(ChangePasswordRequest.shape.newPassword)],
  });
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly done = signal(false);

  protected currentError(): string | null {
    return visibleError(this.form.controls.currentPassword);
  }

  protected newError(): string | null {
    return visibleError(this.form.controls.newPassword);
  }

  protected submit(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.submitting()) {
      return;
    }
    this.submitting.set(true);
    this.error.set(null);
    this.api
      .changePassword(this.form.getRawValue())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.submitting.set(false);
          this.done.set(true);
        },
        error: (error: unknown) => {
          this.submitting.set(false);
          this.error.set(apiErrorMessage(error, t("auth.passwordDialog.failed")));
        },
      });
  }
}
