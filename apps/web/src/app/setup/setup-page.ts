import { DOCUMENT } from "@angular/common";
import { HttpErrorResponse } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, type ValidationErrors } from "@angular/forms";
import { Router } from "@angular/router";
import { SetupAddressStep, SetupAdminStep, SetupInstanceStep, SetupRequest, SetupWorkspaceStep } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { AuthState } from "../auth/auth-state";
import { visibleError, zodValidator } from "../auth/zod-validator";

export const SETUP_STEPS = ["Instanz", "Admin-Konto", "Adresse bestätigen", "Erster Workspace"] as const;

/** Beide Passwortfelder müssen übereinstimmen (nur im Formular, der Server bekommt das Passwort einmal). */
function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const password: unknown = group.get("password")?.value;
  const repeat: unknown = group.get("passwordRepeat")?.value;
  return password === repeat ? null : { message: "Die Passwörter stimmen nicht überein." };
}

@Component({
  selector: "orca-setup-page",
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Orca einrichten</h1>
    <ol class="steps" aria-label="Fortschritt">
      @for (name of steps; track name; let i = $index) {
        <li [class.current]="i === step()" [attr.aria-current]="i === step() ? 'step' : null">{{ name }}</li>
      }
    </ol>

    @switch (step()) {
      @case (0) {
        <form [formGroup]="instanceForm" (ngSubmit)="next()" novalidate>
          <label for="instanceName">Name der Instanz</label>
          <input id="instanceName" formControlName="instanceName" />
          @if (error(instanceForm.controls.instanceName); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          <div class="actions"><button type="submit">Weiter</button></div>
        </form>
      }
      @case (1) {
        <form [formGroup]="adminForm" (ngSubmit)="next()" novalidate>
          <label for="adminDisplayName">Ihr Name</label>
          <input id="adminDisplayName" autocomplete="name" formControlName="adminDisplayName" />
          @if (error(adminForm.controls.adminDisplayName); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          <label for="adminEmail">E-Mail</label>
          <input id="adminEmail" type="email" autocomplete="username" formControlName="adminEmail" />
          @if (error(adminForm.controls.adminEmail); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          <label for="password">Passwort (mindestens 10 Zeichen)</label>
          <input id="password" type="password" autocomplete="new-password" formControlName="password" />
          @if (error(adminForm.controls.password); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          <label for="passwordRepeat">Passwort wiederholen</label>
          <input id="passwordRepeat" type="password" autocomplete="new-password" formControlName="passwordRepeat" />
          @if (error(adminForm); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          <div class="actions">
            <button type="button" (click)="back()">Zurück</button>
            <button type="submit">Weiter</button>
          </div>
        </form>
      }
      @case (2) {
        <form [formGroup]="addressForm" (ngSubmit)="next()" novalidate>
          <label for="publicUrl">Öffentliche Adresse der Instanz</label>
          <input id="publicUrl" type="url" formControlName="publicUrl" />
          <p class="hint">Unter dieser Adresse erreichen Mitglieder und Hosts die Instanz. Vorgeschlagen ist die Adresse, die Sie gerade verwenden.</p>
          @if (error(addressForm.controls.publicUrl); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          <div class="actions">
            <button type="button" (click)="back()">Zurück</button>
            <button type="submit">Weiter</button>
          </div>
        </form>
      }
      @case (3) {
        <form [formGroup]="workspaceForm" (ngSubmit)="finish()" novalidate>
          <label for="workspaceName">Name des ersten Workspace</label>
          <input id="workspaceName" formControlName="workspaceName" />
          @if (error(workspaceForm.controls.workspaceName); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          @if (submitError(); as message) {
            <p class="field-error" role="alert" data-testid="setup-error">{{ message }}</p>
          }
          <div class="actions">
            <button type="button" (click)="back()">Zurück</button>
            <button type="submit" [disabled]="submitting()">Einrichtung abschliessen</button>
          </div>
        </form>
      }
    }
  `,
  styles: `
    form {
      display: grid;
      gap: 0.5rem;
      max-width: 28rem;
    }
    input {
      padding: 0.5rem;
      font: inherit;
    }
    button {
      padding: 0.5rem 1rem;
      font: inherit;
    }
    .actions {
      display: flex;
      gap: 0.5rem;
      margin-top: 0.5rem;
    }
    .steps {
      display: flex;
      gap: 1rem;
      padding: 0;
      list-style-position: inside;
      color: #57606a;
    }
    .steps .current {
      color: #0b3d5c;
      font-weight: 600;
    }
    .hint {
      margin: 0;
      color: #57606a;
      font-size: 0.875rem;
    }
    .field-error {
      color: #b00020;
      margin: 0;
    }
  `,
})
export class SetupPage {
  private readonly api = inject(ApiClient);
  private readonly authState = inject(AuthState);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly steps = SETUP_STEPS;
  readonly step = signal(0);
  protected readonly submitting = signal(false);
  protected readonly submitError = signal<string | null>(null);

  // Jedes Feld nutzt das Zod-Schema der jeweiligen Stufe aus @orca/protocol, damit Client und Server gleich prüfen.
  readonly instanceForm = this.fb.group({
    instanceName: ["", zodValidator(SetupInstanceStep.shape.instanceName)],
  });
  readonly adminForm = this.fb.group(
    {
      adminDisplayName: ["", zodValidator(SetupAdminStep.shape.adminDisplayName)],
      adminEmail: ["", zodValidator(SetupAdminStep.shape.adminEmail)],
      password: ["", zodValidator(SetupAdminStep.shape.password)],
      passwordRepeat: [""],
    },
    { validators: [passwordsMatch] },
  );
  /** Die Adresse ist mit dem aktuellen Origin des Browsers vorbelegt. */
  readonly addressForm = this.fb.group({
    publicUrl: [inject(DOCUMENT).location.origin, zodValidator(SetupAddressStep.shape.publicUrl)],
  });
  readonly workspaceForm = this.fb.group({
    workspaceName: ["", zodValidator(SetupWorkspaceStep.shape.workspaceName)],
  });

  private readonly forms = [this.instanceForm, this.adminForm, this.addressForm, this.workspaceForm] as const;

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
  }

  /** Weiter zum nächsten Schritt, aber nur wenn der aktuelle gültig ist. */
  next(): void {
    const form = this.forms[this.step()];
    form?.markAllAsTouched();
    if (form === undefined || form.invalid) {
      return;
    }
    this.step.update((value) => Math.min(value + 1, this.steps.length - 1));
  }

  back(): void {
    this.step.update((value) => Math.max(value - 1, 0));
  }

  finish(): void {
    this.workspaceForm.markAllAsTouched();
    if (this.workspaceForm.invalid || this.submitting()) {
      return;
    }
    const { adminDisplayName, adminEmail, password } = this.adminForm.getRawValue();
    const request = SetupRequest.safeParse({
      ...this.instanceForm.getRawValue(),
      adminDisplayName,
      adminEmail,
      password,
      ...this.addressForm.getRawValue(),
      ...this.workspaceForm.getRawValue(),
    });
    if (!request.success) {
      this.submitError.set("Bitte die Angaben in allen Schritten prüfen.");
      return;
    }
    this.submitting.set(true);
    this.submitError.set(null);
    this.api
      .completeSetup(request.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (user) => {
          this.authState.setUser(user);
          void this.router.navigateByUrl("/");
        },
        error: (error: unknown) => {
          this.submitting.set(false);
          if (error instanceof HttpErrorResponse && error.status === 409) {
            this.submitError.set("Die Einrichtung wurde bereits abgeschlossen. Bitte melden Sie sich an.");
          } else {
            this.submitError.set("Die Einrichtung ist fehlgeschlagen. Bitte die Angaben prüfen und erneut versuchen.");
          }
        },
      });
  }
}
