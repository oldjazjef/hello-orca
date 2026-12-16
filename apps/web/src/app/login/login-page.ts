import { HttpErrorResponse } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { ActivatedRoute, Router } from "@angular/router";
import { LoginRequest } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { AuthState } from "../auth/auth-state";
import { LanguageSwitch } from "../auth/language-switch";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { t } from "../i18n/i18n";
import { AuthCard } from "../ui/auth-card";
import { FormField } from "../ui/form-field";

@Component({
  selector: "orca-login-page",
  imports: [ReactiveFormsModule, AuthCard, FormField, LanguageSwitch],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-auth-card [heading]="t('auth.login.heading')" [description]="t('auth.login.description')">
      <form class="form" [formGroup]="form" (ngSubmit)="submit()" novalidate>
        <orca-form-field [label]="t('auth.login.email')" inputId="email" [error]="emailError()">
          <input id="email" type="email" autocomplete="username" formControlName="email" />
        </orca-form-field>
        <orca-form-field [label]="t('auth.login.password')" inputId="password" [error]="passwordError()">
          <input id="password" type="password" autocomplete="current-password" formControlName="password" />
        </orca-form-field>
        @if (error(); as message) {
          <p class="field-error" role="alert" data-testid="login-error">{{ message }}</p>
        }
        <button type="submit" class="btn btn-primary" [disabled]="submitting()">{{ t("auth.login.submit") }}</button>
      </form>
      <orca-language-switch />
    </orca-auth-card>
  `,
})
export class LoginPage {
  protected readonly t = t;
  private readonly api = inject(ApiClient);
  private readonly authState = inject(AuthState);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly form = inject(NonNullableFormBuilder).group({
    email: ["", zodValidator(LoginRequest.shape.email)],
    password: ["", zodValidator(LoginRequest.shape.password)],
  });
  protected readonly submitting = signal(false);
  protected readonly error = signal<string | null>(null);

  protected emailError(): string | null {
    return visibleError(this.form.controls.email);
  }

  protected passwordError(): string | null {
    return visibleError(this.form.controls.password);
  }

  protected submit(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.submitting()) {
      return;
    }
    this.submitting.set(true);
    this.error.set(null);
    this.api
      .login(this.form.getRawValue())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (user) => {
          this.authState.setUser(user);
          void this.router.navigateByUrl(safeReturnUrl(this.route.snapshot.queryParamMap.get("returnUrl")));
        },
        error: (error: unknown) => {
          this.submitting.set(false);
          this.error.set(loginErrorMessage(error));
        },
      });
  }
}

/** After sign-in only return to invitation pages of this app (no open redirect to foreign addresses). */
export function safeReturnUrl(value: string | null): string {
  return value !== null && /^\/invite\/[A-Za-z0-9_%-]+$/.test(value) ? value : "/";
}

function loginErrorMessage(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 401) {
      return t("auth.login.wrongCredentials");
    }
    if (error.status === 429) {
      return t("auth.login.tooManyAttempts");
    }
  }
  return t("auth.login.failed");
}
