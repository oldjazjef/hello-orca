import { DOCUMENT } from "@angular/common";
import { HttpErrorResponse } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, type ValidationErrors } from "@angular/forms";
import { Router } from "@angular/router";
import { SetupAddressStep, SetupAdminStep, SetupInstanceStep, SetupRequest, SetupToken, SetupWorkspaceStep } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { AuthState } from "../auth/auth-state";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { AuthCard } from "../ui/auth-card";
import { FormField } from "../ui/form-field";

export const SETUP_STEPS = ["Instanz", "Admin-Konto", "Adresse bestätigen", "Erster Workspace"] as const;

/** Beide Passwortfelder müssen übereinstimmen (nur im Formular, der Server bekommt das Passwort einmal). */
function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const password: unknown = group.get("password")?.value;
  const repeat: unknown = group.get("passwordRepeat")?.value;
  return password === repeat ? null : { message: "Die Passwörter stimmen nicht überein." };
}

@Component({
  selector: "orca-setup-page",
  imports: [ReactiveFormsModule, AuthCard, FormField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-auth-card heading="hello-orca einrichten" description="In vier kurzen Schritten ist Ihre Instanz bereit." width="32rem">
      <ol class="steps" aria-label="Fortschritt">
        @for (name of steps; track name; let i = $index) {
          <li [class.current]="i === step()" [class.done]="i < step()" [attr.aria-current]="i === step() ? 'step' : null">
            {{ name }}
          </li>
        }
      </ol>

      @switch (step()) {
        @case (0) {
          <form class="form" [formGroup]="instanceForm" (ngSubmit)="next()" novalidate>
            @if (tokenRequired()) {
              <orca-form-field
                label="Setup-Code"
                inputId="setupToken"
                hint="Steht in der Server-Konfiguration (ORCA_SETUP_TOKEN), z. B. in Coolify unter Environment Variables."
                [error]="error(instanceForm.controls.setupToken)"
              >
                <input id="setupToken" type="password" autocomplete="off" formControlName="setupToken" />
              </orca-form-field>
            }
            <orca-form-field label="Name der Instanz" inputId="instanceName" [error]="error(instanceForm.controls.instanceName)">
              <input id="instanceName" formControlName="instanceName" />
            </orca-form-field>
            <div class="actions"><button type="submit" class="btn btn-primary">Weiter</button></div>
          </form>
        }
        @case (1) {
          <form class="form" [formGroup]="adminForm" (ngSubmit)="next()" novalidate>
            <orca-form-field label="Ihr Name" inputId="adminDisplayName" [error]="error(adminForm.controls.adminDisplayName)">
              <input id="adminDisplayName" autocomplete="name" formControlName="adminDisplayName" />
            </orca-form-field>
            <orca-form-field label="E-Mail" inputId="adminEmail" [error]="error(adminForm.controls.adminEmail)">
              <input id="adminEmail" type="email" autocomplete="username" formControlName="adminEmail" />
            </orca-form-field>
            <orca-form-field label="Passwort (mindestens 10 Zeichen)" inputId="password" [error]="error(adminForm.controls.password)">
              <input id="password" type="password" autocomplete="new-password" formControlName="password" />
            </orca-form-field>
            <orca-form-field label="Passwort wiederholen" inputId="passwordRepeat" [error]="error(adminForm)">
              <input id="passwordRepeat" type="password" autocomplete="new-password" formControlName="passwordRepeat" />
            </orca-form-field>
            <div class="actions">
              <button type="button" (click)="back()">Zurück</button>
              <button type="submit" class="btn btn-primary">Weiter</button>
            </div>
          </form>
        }
        @case (2) {
          <form class="form" [formGroup]="addressForm" (ngSubmit)="next()" novalidate>
            <orca-form-field
              label="Öffentliche Adresse der Instanz"
              inputId="publicUrl"
              hint="Unter dieser Adresse erreichen Mitglieder und Hosts die Instanz. Vorgeschlagen ist die Adresse, die Sie gerade verwenden."
              [error]="error(addressForm.controls.publicUrl)"
            >
              <input id="publicUrl" type="url" formControlName="publicUrl" />
            </orca-form-field>
            <div class="actions">
              <button type="button" (click)="back()">Zurück</button>
              <button type="submit" class="btn btn-primary">Weiter</button>
            </div>
          </form>
        }
        @case (3) {
          <form class="form" [formGroup]="workspaceForm" (ngSubmit)="finish()" novalidate>
            <orca-form-field label="Name des ersten Workspace" inputId="workspaceName" [error]="error(workspaceForm.controls.workspaceName)">
              <input id="workspaceName" formControlName="workspaceName" />
            </orca-form-field>
            @if (submitError(); as message) {
              <p class="field-error" role="alert" data-testid="setup-error">{{ message }}</p>
            }
            <div class="actions">
              <button type="button" (click)="back()">Zurück</button>
              <button type="submit" class="btn btn-primary" [disabled]="submitting()">Einrichtung abschliessen</button>
            </div>
          </form>
        }
      }
    </orca-auth-card>
  `,
  styles: `
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: calc(var(--spacing) * 2);
      margin-block-start: var(--spacing);
    }
    .steps {
      display: flex;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: 0;
      list-style: none;
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .steps li {
      display: flex;
      flex: 1;
      flex-direction: column;
      gap: calc(var(--spacing) * 1.5);
      padding-block-start: calc(var(--spacing) * 2);
      border-block-start: calc(var(--border-width) * 3) solid var(--track);
    }
    .steps li.done,
    .steps li.current {
      border-block-start-color: var(--primary);
    }
    .steps .current {
      color: var(--primary);
      font-weight: 600;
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
  /** Der Server verlangt einen Setup-Code (`ORCA_SETUP_TOKEN`); der Route-Guard hat den Status schon abgerufen. */
  protected readonly tokenRequired = this.authState.setupTokenRequired;
  protected readonly submitting = signal(false);
  protected readonly submitError = signal<string | null>(null);

  // Jedes Feld nutzt das Zod-Schema der jeweiligen Stufe aus @orca/protocol, damit Client und Server gleich prüfen.
  readonly instanceForm = this.fb.group({
    instanceName: ["", zodValidator(SetupInstanceStep.shape.instanceName)],
    setupToken: ["", zodValidator(SetupToken)],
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
    if (this.step() === 0 && this.tokenRequired() && this.instanceForm.controls.setupToken.value.trim() === "") {
      this.instanceForm.controls.setupToken.setErrors({ zod: "Bitte den Setup-Code eingeben." });
    }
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
      instanceName: this.instanceForm.getRawValue().instanceName,
      ...(this.tokenRequired() ? { setupToken: this.instanceForm.getRawValue().setupToken } : {}),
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
          if (error instanceof HttpErrorResponse && error.status === 403) {
            this.submitError.set("Der Setup-Code stimmt nicht.");
          } else if (error instanceof HttpErrorResponse && error.status === 409) {
            this.submitError.set("Die Einrichtung wurde bereits abgeschlossen. Bitte melden Sie sich an.");
          } else {
            this.submitError.set("Die Einrichtung ist fehlgeschlagen. Bitte die Angaben prüfen und erneut versuchen.");
          }
        },
      });
  }
}
