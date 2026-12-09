import { ChangeDetectionStrategy, Component, DestroyRef, inject, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { ChangePasswordRequest } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { Dialog } from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { visibleError, zodValidator } from "./zod-validator";

/** Dialog «Passwort ändern» aus dem Benutzermenü. Alle anderen Sitzungen des Kontos werden beendet. */
@Component({
  selector: "orca-change-password-dialog",
  imports: [ReactiveFormsModule, Dialog, FormField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-dialog heading="Passwort ändern" (closed)="closed.emit()">
      @if (done()) {
        <p role="status" data-testid="password-changed">Das Passwort wurde geändert. Alle anderen Sitzungen wurden abgemeldet.</p>
        <div class="inline-actions actions">
          <button type="button" class="btn btn-primary" (click)="closed.emit()">Schliessen</button>
        </div>
      } @else {
        <form class="form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
          <orca-form-field label="Aktuelles Passwort" inputId="current-password" [error]="currentError()">
            <input id="current-password" type="password" autocomplete="current-password" formControlName="currentPassword" />
          </orca-form-field>
          <orca-form-field label="Neues Passwort" inputId="new-password" [error]="newError()" hint="Mindestens 10 Zeichen. Andere Sitzungen werden dabei abgemeldet.">
            <input id="new-password" type="password" autocomplete="new-password" formControlName="newPassword" />
          </orca-form-field>
          @if (error(); as message) {
            <p class="field-error" role="alert" data-testid="password-error">{{ message }}</p>
          }
          <div class="inline-actions actions">
            <button type="button" (click)="closed.emit()">Abbrechen</button>
            <button type="submit" class="btn btn-primary" [disabled]="submitting()">Passwort ändern</button>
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
          this.error.set(apiErrorMessage(error, "Das Passwort konnte nicht geändert werden."));
        },
      });
  }
}
