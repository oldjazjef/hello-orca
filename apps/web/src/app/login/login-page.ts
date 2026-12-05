import { HttpErrorResponse } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { ActivatedRoute, Router } from "@angular/router";
import { LoginRequest } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { AuthState } from "../auth/auth-state";
import { visibleError, zodValidator } from "../auth/zod-validator";

@Component({
  selector: "orca-login-page",
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1>Anmelden</h1>
    <form [formGroup]="form" (ngSubmit)="submit()" novalidate>
      <label for="email">E-Mail</label>
      <input id="email" type="email" autocomplete="username" formControlName="email" />
      @if (emailError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }

      <label for="password">Passwort</label>
      <input id="password" type="password" autocomplete="current-password" formControlName="password" />
      @if (passwordError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }

      @if (error(); as message) {
        <p class="field-error" role="alert" data-testid="login-error">{{ message }}</p>
      }
      <button type="submit" [disabled]="submitting()">Anmelden</button>
    </form>
  `,
  styles: `
    form {
      display: grid;
      gap: 0.5rem;
      max-width: 24rem;
    }
    input {
      padding: 0.5rem;
      font: inherit;
    }
    button {
      padding: 0.5rem 1rem;
      font: inherit;
      justify-self: start;
    }
    .field-error {
      color: #b00020;
      margin: 0;
    }
  `,
})
export class LoginPage {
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

/** Nach der Anmeldung nur zu Einladungsseiten dieser App zurück (kein Open Redirect auf fremde Adressen). */
export function safeReturnUrl(value: string | null): string {
  return value !== null && /^\/invite\/[A-Za-z0-9_%-]+$/.test(value) ? value : "/";
}

function loginErrorMessage(error: unknown): string {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 401) {
      return "E-Mail oder Passwort ist falsch.";
    }
    if (error.status === 429) {
      return "Zu viele Anmeldeversuche. Bitte in einer Minute erneut versuchen.";
    }
  }
  return "Die Anmeldung ist fehlgeschlagen. Bitte später erneut versuchen.";
}
