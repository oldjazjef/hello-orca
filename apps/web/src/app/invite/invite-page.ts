import { HttpErrorResponse } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type AbstractControl, NonNullableFormBuilder, ReactiveFormsModule, type ValidationErrors } from "@angular/forms";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { type AcceptInvitationResponse, InvitationRegistration, type InvitationPreview } from "@orca/protocol";
import { catchError, filter, map, of, switchMap, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { LanguageSwitch } from "../auth/language-switch";
import { PASSWORDS_MISMATCH, visibleError, zodValidator } from "../auth/zod-validator";
import { t } from "../i18n/i18n";
import { AuthCard } from "../ui/auth-card";
import { FormField } from "../ui/form-field";
import { WorkspaceState } from "../workspace/workspace-state";

/** States of the invitation page: loading, link invalid (unknown or no longer valid), ready to join. */
export type InviteState =
  | { readonly kind: "loading" }
  | { readonly kind: "unknown" }
  | { readonly kind: "gone"; readonly message: string }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly preview: InvitationPreview };

function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const password: unknown = group.get("password")?.value;
  const repeat: unknown = group.get("passwordRepeat")?.value;
  return password === repeat ? null : { message: PASSWORDS_MISMATCH };
}

/** Public page `/invite/:token` (FR-SRV-07): show the workspace, then join or create an account. */
@Component({
  selector: "orca-invite-page",
  imports: [ReactiveFormsModule, RouterLink, AuthCard, FormField, LanguageSwitch],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <orca-auth-card [heading]="t('auth.invite.heading')">
          <p role="status">{{ t("auth.invite.checking") }}</p>
          <orca-language-switch />
        </orca-auth-card>
      }
      @case ("unknown") {
        <orca-auth-card [heading]="t('auth.invite.unknownHeading')">
          <p role="alert" data-testid="invite-state">{{ t("auth.invite.unknown") }}</p>
          <orca-language-switch />
        </orca-auth-card>
      }
      @case ("gone") {
        <orca-auth-card [heading]="t('auth.invite.goneHeading')">
          <p role="alert" data-testid="invite-state">{{ t("auth.invite.goneSuffix", { message: current.message }) }}</p>
          <orca-language-switch />
        </orca-auth-card>
      }
      @case ("error") {
        <orca-auth-card [heading]="t('auth.invite.heading')">
          <p role="alert" class="error" data-testid="invite-state">{{ t("auth.invite.loadFailed") }}</p>
          <orca-language-switch />
        </orca-auth-card>
      }
      @case ("ready") {
        <orca-auth-card
          [heading]="t('auth.invite.readyHeading', { workspace: current.preview.workspaceName })"
          [description]="t('auth.invite.readyDescription', { instance: current.preview.instanceName, workspace: current.preview.workspaceName })"
        >
          @if (current.preview.requiresRegistration) {
            <form class="form" [formGroup]="form" (ngSubmit)="register()" novalidate data-testid="register-form">
              <orca-form-field [label]="t('auth.invite.yourName')" inputId="displayName" [error]="error(form.controls.displayName)">
                <input id="displayName" autocomplete="name" formControlName="displayName" />
              </orca-form-field>
              <orca-form-field [label]="t('auth.invite.email')" inputId="email" [error]="error(form.controls.email)">
                <input id="email" type="email" autocomplete="username" formControlName="email" />
              </orca-form-field>
              <orca-form-field [label]="t('auth.invite.password')" inputId="password" [error]="error(form.controls.password)">
                <input id="password" type="password" autocomplete="new-password" formControlName="password" />
              </orca-form-field>
              <orca-form-field [label]="t('auth.invite.passwordRepeat')" inputId="passwordRepeat" [error]="error(form)">
                <input id="passwordRepeat" type="password" autocomplete="new-password" formControlName="passwordRepeat" />
              </orca-form-field>
              @if (submitError(); as message) {
                <p class="field-error" role="alert" data-testid="invite-error">{{ message }}</p>
              }
              <button type="submit" class="btn btn-primary" [disabled]="submitting()">{{ t("auth.invite.register") }}</button>
            </form>
            <p class="muted">
              {{ t("auth.invite.haveAccount") }}
              <a routerLink="/login" [queryParams]="{ returnUrl: returnUrl() }">{{ t("auth.invite.signIn") }}</a>
            </p>
          } @else {
            @if (submitError(); as message) {
              <p class="field-error" role="alert" data-testid="invite-error">{{ message }}</p>
            }
            <button type="button" class="btn btn-primary" [disabled]="submitting()" (click)="join()">{{ t("auth.invite.join") }}</button>
          }
          <orca-language-switch />
        </orca-auth-card>
      }
    }
  `,
})
export class InvitePage {
  protected readonly t = t;
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly authState = inject(AuthState);
  private readonly workspaceState = inject(WorkspaceState);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly state = signal<InviteState>({ kind: "loading" });
  protected readonly submitting = signal(false);
  protected readonly submitError = signal<string | null>(null);
  protected readonly returnUrl = signal("/");
  private token = "";

  // The same schemas as on the server (@orca/protocol).
  readonly form = inject(NonNullableFormBuilder).group(
    {
      displayName: ["", zodValidator(InvitationRegistration.shape.displayName)],
      email: ["", zodValidator(InvitationRegistration.shape.email)],
      password: ["", zodValidator(InvitationRegistration.shape.password)],
      passwordRepeat: [""],
    },
    { validators: [passwordsMatch] },
  );

  constructor() {
    this.route.paramMap
      .pipe(
        map((params) => params.get("token")),
        filter((token) => token !== null),
        tap((token) => {
          this.token = token;
          this.returnUrl.set(`/invite/${encodeURIComponent(token)}`);
          this.state.set({ kind: "loading" });
        }),
        switchMap((token) =>
          this.api.getInvitationPreview(token).pipe(
            map((preview): InviteState => ({ kind: "ready", preview })),
            catchError((error: unknown) => of(stateForError(error))),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((next) => {
        this.state.set(next);
      });
  }

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
  }

  /** Join while signed in. */
  join(): void {
    if (this.submitting()) {
      return;
    }
    this.start();
    this.api
      .joinInvitation(this.token)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (result) => { this.done(result, false); }, error: (error: unknown) => { this.fail(error); } });
  }

  /** Without sign-in: create an account, join, get signed in. */
  register(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.submitting()) {
      return;
    }
    const registration = InvitationRegistration.safeParse(this.form.getRawValue());
    if (!registration.success) {
      this.submitError.set(t("auth.invite.checkEntries"));
      return;
    }
    this.start();
    this.api
      .registerViaInvitation(this.token, registration.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({ next: (result) => { this.done(result, true); }, error: (error: unknown) => { this.fail(error); } });
  }

  private start(): void {
    this.submitting.set(true);
    this.submitError.set(null);
  }

  private done(result: AcceptInvitationResponse, loggedInNow: boolean): void {
    if (loggedInNow) {
      this.authState.setUser(result.user);
    }
    this.workspaceState.load();
    void this.router.navigate(["/w", result.workspaceId]);
  }

  private fail(error: unknown): void {
    this.submitting.set(false);
    if (error instanceof HttpErrorResponse && error.status === 410) {
      this.state.set(stateForError(error));
      return;
    }
    this.submitError.set(apiErrorMessage(error, t("auth.invite.joinFailed")));
  }
}

function stateForError(error: unknown): InviteState {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 404) {
      return { kind: "unknown" };
    }
    if (error.status === 410) {
      return { kind: "gone", message: apiErrorMessage(error, t("auth.invite.goneFallback")) };
    }
  }
  return { kind: "error" };
}
