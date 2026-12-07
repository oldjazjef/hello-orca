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
import { visibleError, zodValidator } from "../auth/zod-validator";
import { AuthCard } from "../ui/auth-card";
import { FormField } from "../ui/form-field";
import { WorkspaceState } from "../workspace/workspace-state";

/** Zustände der Einladungsseite: laden, Link ungültig (unbekannt bzw. nicht mehr gültig), bereit zum Beitritt. */
export type InviteState =
  | { readonly kind: "loading" }
  | { readonly kind: "unknown" }
  | { readonly kind: "gone"; readonly message: string }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly preview: InvitationPreview };

function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const password: unknown = group.get("password")?.value;
  const repeat: unknown = group.get("passwordRepeat")?.value;
  return password === repeat ? null : { message: "Die Passwörter stimmen nicht überein." };
}

/** Öffentliche Seite `/invite/:token` (FR-SRV-07): Workspace anzeigen, dann beitreten oder ein Konto anlegen. */
@Component({
  selector: "orca-invite-page",
  imports: [ReactiveFormsModule, RouterLink, AuthCard, FormField],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <orca-auth-card heading="Einladung">
          <p role="status">Einladung wird geprüft …</p>
        </orca-auth-card>
      }
      @case ("unknown") {
        <orca-auth-card heading="Einladung nicht gefunden">
          <p role="alert" data-testid="invite-state">Dieser Einladungslink ist ungültig. Bitte lassen Sie sich einen neuen Link senden.</p>
        </orca-auth-card>
      }
      @case ("gone") {
        <orca-auth-card heading="Einladung nicht mehr gültig">
          <p role="alert" data-testid="invite-state">{{ current.message }} Bitte lassen Sie sich einen neuen Link senden.</p>
        </orca-auth-card>
      }
      @case ("error") {
        <orca-auth-card heading="Einladung">
          <p role="alert" class="error" data-testid="invite-state">Die Einladung konnte nicht geladen werden. Bitte später erneut versuchen.</p>
        </orca-auth-card>
      }
      @case ("ready") {
        <orca-auth-card
          [heading]="'Einladung zu «' + current.preview.workspaceName + '»'"
          [description]="'Sie wurden auf der Instanz «' + current.preview.instanceName + '» in den Workspace «' + current.preview.workspaceName + '» eingeladen.'"
        >
          @if (current.preview.requiresRegistration) {
            <form class="form" [formGroup]="form" (ngSubmit)="register()" novalidate data-testid="register-form">
              <orca-form-field label="Ihr Name" inputId="displayName" [error]="error(form.controls.displayName)">
                <input id="displayName" autocomplete="name" formControlName="displayName" />
              </orca-form-field>
              <orca-form-field label="E-Mail" inputId="email" [error]="error(form.controls.email)">
                <input id="email" type="email" autocomplete="username" formControlName="email" />
              </orca-form-field>
              <orca-form-field label="Passwort" inputId="password" [error]="error(form.controls.password)">
                <input id="password" type="password" autocomplete="new-password" formControlName="password" />
              </orca-form-field>
              <orca-form-field label="Passwort wiederholen" inputId="passwordRepeat" [error]="error(form)">
                <input id="passwordRepeat" type="password" autocomplete="new-password" formControlName="passwordRepeat" />
              </orca-form-field>
              @if (submitError(); as message) {
                <p class="field-error" role="alert" data-testid="invite-error">{{ message }}</p>
              }
              <button type="submit" class="btn btn-primary" [disabled]="submitting()">Konto erstellen und beitreten</button>
            </form>
            <p class="muted">
              Sie haben schon ein Konto?
              <a routerLink="/login" [queryParams]="{ returnUrl: returnUrl() }">Anmelden</a>
            </p>
          } @else {
            @if (submitError(); as message) {
              <p class="field-error" role="alert" data-testid="invite-error">{{ message }}</p>
            }
            <button type="button" class="btn btn-primary" [disabled]="submitting()" (click)="join()">Beitreten</button>
          }
        </orca-auth-card>
      }
    }
  `,
})
export class InvitePage {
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

  // Dieselben Schemas wie auf dem Server (@orca/protocol).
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

  /** Angemeldet beitreten. */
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

  /** Ohne Anmeldung: Konto anlegen, beitreten, angemeldet werden. */
  register(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.submitting()) {
      return;
    }
    const registration = InvitationRegistration.safeParse(this.form.getRawValue());
    if (!registration.success) {
      this.submitError.set("Bitte die Angaben prüfen.");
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
    this.submitError.set(apiErrorMessage(error, "Der Beitritt ist fehlgeschlagen. Bitte später erneut versuchen."));
  }
}

function stateForError(error: unknown): InviteState {
  if (error instanceof HttpErrorResponse) {
    if (error.status === 404) {
      return { kind: "unknown" };
    }
    if (error.status === 410) {
      return { kind: "gone", message: apiErrorMessage(error, "Diese Einladung ist nicht mehr gültig.") };
    }
  }
  return { kind: "error" };
}
