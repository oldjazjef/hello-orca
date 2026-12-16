import { DOCUMENT } from "@angular/common";
import { HttpErrorResponse } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, type ValidationErrors } from "@angular/forms";
import { Router } from "@angular/router";
import { SetupAddressStep, SetupAdminStep, SetupInstanceStep, SetupRequest, SetupToken, SetupWorkspaceStep } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { AuthState } from "../auth/auth-state";
import { LanguageSwitch } from "../auth/language-switch";
import { PASSWORDS_MISMATCH, SETUP_TOKEN_REQUIRED, visibleError, zodValidator } from "../auth/zod-validator";
import { t } from "../i18n/i18n";
import { AuthCard } from "../ui/auth-card";
import { FormField } from "../ui/form-field";

/** Message keys of the four wizard steps, in order. */
export const SETUP_STEPS = ["auth.setup.steps.instance", "auth.setup.steps.admin", "auth.setup.steps.address", "auth.setup.steps.workspace"] as const;

/** Both password fields must match (form only; the server receives the password once). */
function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const password: unknown = group.get("password")?.value;
  const repeat: unknown = group.get("passwordRepeat")?.value;
  return password === repeat ? null : { message: PASSWORDS_MISMATCH };
}

@Component({
  selector: "orca-setup-page",
  imports: [ReactiveFormsModule, AuthCard, FormField, LanguageSwitch],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-auth-card [heading]="t('auth.setup.heading')" [description]="t('auth.setup.description')" width="32rem">
      <ol class="steps" [attr.aria-label]="t('auth.setup.progress')">
        @for (name of steps; track name; let i = $index) {
          <li [class.current]="i === step()" [class.done]="i < step()" [attr.aria-current]="i === step() ? 'step' : null">
            {{ t(name) }}
          </li>
        }
      </ol>

      @switch (step()) {
        @case (0) {
          <form class="form" [formGroup]="instanceForm" (ngSubmit)="next()" novalidate>
            @if (tokenRequired()) {
              <orca-form-field
                [label]="t('auth.setup.token')"
                inputId="setupToken"
                [hint]="t('auth.setup.tokenHint')"
                [error]="error(instanceForm.controls.setupToken)"
              >
                <input id="setupToken" type="password" autocomplete="off" formControlName="setupToken" />
              </orca-form-field>
            }
            <orca-form-field [label]="t('auth.setup.instanceName')" inputId="instanceName" [error]="error(instanceForm.controls.instanceName)">
              <input id="instanceName" formControlName="instanceName" />
            </orca-form-field>
            <div class="actions"><button type="submit" class="btn btn-primary">{{ t("auth.setup.next") }}</button></div>
          </form>
        }
        @case (1) {
          <form class="form" [formGroup]="adminForm" (ngSubmit)="next()" novalidate>
            <orca-form-field [label]="t('auth.setup.yourName')" inputId="adminDisplayName" [error]="error(adminForm.controls.adminDisplayName)">
              <input id="adminDisplayName" autocomplete="name" formControlName="adminDisplayName" />
            </orca-form-field>
            <orca-form-field [label]="t('auth.setup.email')" inputId="adminEmail" [error]="error(adminForm.controls.adminEmail)">
              <input id="adminEmail" type="email" autocomplete="username" formControlName="adminEmail" />
            </orca-form-field>
            <orca-form-field [label]="t('auth.setup.password')" inputId="password" [error]="error(adminForm.controls.password)">
              <input id="password" type="password" autocomplete="new-password" formControlName="password" />
            </orca-form-field>
            <orca-form-field [label]="t('auth.setup.passwordRepeat')" inputId="passwordRepeat" [error]="error(adminForm)">
              <input id="passwordRepeat" type="password" autocomplete="new-password" formControlName="passwordRepeat" />
            </orca-form-field>
            <div class="actions">
              <button type="button" (click)="back()">{{ t("auth.setup.back") }}</button>
              <button type="submit" class="btn btn-primary">{{ t("auth.setup.next") }}</button>
            </div>
          </form>
        }
        @case (2) {
          <form class="form" [formGroup]="addressForm" (ngSubmit)="next()" novalidate>
            <orca-form-field
              [label]="t('auth.setup.publicUrl')"
              inputId="publicUrl"
              [hint]="t('auth.setup.publicUrlHint')"
              [error]="error(addressForm.controls.publicUrl)"
            >
              <input id="publicUrl" type="url" formControlName="publicUrl" />
            </orca-form-field>
            <div class="actions">
              <button type="button" (click)="back()">{{ t("auth.setup.back") }}</button>
              <button type="submit" class="btn btn-primary">{{ t("auth.setup.next") }}</button>
            </div>
          </form>
        }
        @case (3) {
          <form class="form" [formGroup]="workspaceForm" (ngSubmit)="finish()" novalidate>
            <orca-form-field [label]="t('auth.setup.workspaceName')" inputId="workspaceName" [error]="error(workspaceForm.controls.workspaceName)">
              <input id="workspaceName" formControlName="workspaceName" />
            </orca-form-field>
            @if (submitError(); as message) {
              <p class="field-error" role="alert" data-testid="setup-error">{{ message }}</p>
            }
            <div class="actions">
              <button type="button" (click)="back()">{{ t("auth.setup.back") }}</button>
              <button type="submit" class="btn btn-primary" [disabled]="submitting()">{{ t("auth.setup.finish") }}</button>
            </div>
          </form>
        }
      }
      <orca-language-switch />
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
  protected readonly t = t;
  private readonly api = inject(ApiClient);
  private readonly authState = inject(AuthState);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly steps = SETUP_STEPS;
  readonly step = signal(0);
  /** The server requires a setup code (`ORCA_SETUP_TOKEN`); the route guard has already fetched the status. */
  protected readonly tokenRequired = this.authState.setupTokenRequired;
  protected readonly submitting = signal(false);
  protected readonly submitError = signal<string | null>(null);

  // Each field uses the Zod schema of its step from @orca/protocol, so client and server validate the same way.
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
  /** The address is prefilled with the browser's current origin. */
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

  /** Moves on to the next step, but only if the current one is valid. */
  next(): void {
    const form = this.forms[this.step()];
    if (this.step() === 0 && this.tokenRequired() && this.instanceForm.controls.setupToken.value.trim() === "") {
      this.instanceForm.controls.setupToken.setErrors({ zod: SETUP_TOKEN_REQUIRED });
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
      this.submitError.set(t("auth.setup.checkAll"));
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
            this.submitError.set(t("auth.setup.wrongToken"));
          } else if (error instanceof HttpErrorResponse && error.status === 409) {
            this.submitError.set(t("auth.setup.alreadyDone"));
          } else {
            this.submitError.set(t("auth.setup.failed"));
          }
        },
      });
  }
}
