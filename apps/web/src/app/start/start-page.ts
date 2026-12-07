import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { Router, RouterLink } from "@angular/router";
import { CreateWorkspaceRequest, type WorkspaceSummary } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { HealthStatus } from "../health/health-status";
import { ROLE_LABELS } from "../workspace/role-labels";
import { WorkspaceState } from "../workspace/workspace-state";

type WorkspacesState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspaces: readonly WorkspaceSummary[] };

@Component({
  selector: "orca-start-page",
  imports: [HealthStatus, RouterLink, ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (authState.user(); as user) {
      <div class="session">
        <span>Angemeldet als <strong data-testid="user-name">{{ user.displayName }}</strong></span>
        <button type="button" (click)="logout()">Abmelden</button>
        <button type="button" (click)="logoutAll()">Überall abmelden</button>
      </div>
    }
    <h1>Willkommen bei Orca</h1>
    <p>Zusammenarbeit von Menschen und KI-Agenten in gemeinsamen Projekten.</p>
    <h2>Ihre Workspaces</h2>
    @let current = workspaces();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status">Workspaces werden geladen …</p>
      }
      @case ("error") {
        <p role="alert" class="error">Die Workspaces konnten nicht geladen werden.</p>
      }
      @case ("loaded") {
        @if (current.workspaces.length === 0) {
          <p>Sie sind noch in keinem Workspace.</p>
        } @else {
          <ul data-testid="workspace-list">
            @for (workspace of current.workspaces; track workspace.id) {
              <li>
                <a [routerLink]="['/w', workspace.id]">{{ workspace.name }}</a>{{ " " }}<small>({{ roleLabel(workspace.role) }})</small>
              </li>
            }
          </ul>
        }
      }
    }
    <h3>Neuen Workspace erstellen</h3>
    <form class="form" [formGroup]="createForm" (ngSubmit)="createWorkspace()" novalidate>
      <label for="workspace-name">Name</label>
      <input id="workspace-name" formControlName="name" />
      @if (nameError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
      @if (createError(); as message) {
        <p class="field-error" role="alert" data-testid="create-workspace-error">{{ message }}</p>
      }
      <button type="submit" [disabled]="creating()">Workspace erstellen</button>
    </form>
    <h2>Systemstatus</h2>
    <orca-health-status />
    @if (authState.user()?.isInstanceAdmin === true) {
      <p><a routerLink="/admin" data-testid="admin-link">Server-Status (Admin)</a></p>
    }
  `,
  styles: `
    .session {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      margin-bottom: 1rem;
    }
    .error {
      color: #b00020;
    }
  `,
})
export class StartPage {
  private readonly api = inject(ApiClient);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly authState = inject(AuthState);
  private readonly workspaceState = inject(WorkspaceState);
  protected readonly workspaces = signal<WorkspacesState>({ kind: "loading" });
  protected readonly createForm = inject(NonNullableFormBuilder).group({
    name: ["", zodValidator(CreateWorkspaceRequest.shape.name)],
  });
  protected readonly creating = signal(false);
  protected readonly createError = signal<string | null>(null);

  constructor() {
    this.api
      .getWorkspaces()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.workspaces.set({ kind: "loaded", workspaces: response.workspaces });
        },
        error: () => {
          this.workspaces.set({ kind: "error" });
        },
      });
  }

  protected nameError(): string | null {
    return visibleError(this.createForm.controls.name);
  }

  protected createWorkspace(): void {
    this.createForm.markAllAsTouched();
    const current = this.workspaces();
    if (this.createForm.invalid || this.creating() || current.kind !== "loaded") {
      return;
    }
    this.creating.set(true);
    this.createError.set(null);
    this.api
      .createWorkspace(this.createForm.getRawValue().name)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (workspace) => {
          this.workspaceState.add(workspace);
          void this.router.navigate(["/w", workspace.id]);
        },
        error: (error: unknown) => {
          this.creating.set(false);
          this.createError.set(apiErrorMessage(error, "Der Workspace konnte nicht erstellt werden."));
        },
      });
  }

  protected roleLabel(role: WorkspaceSummary["role"]): string {
    return ROLE_LABELS[role];
  }

  protected logout(): void {
    this.endSession(this.api.logout());
  }

  protected logoutAll(): void {
    this.endSession(this.api.logoutAll());
  }

  private endSession(request: ReturnType<ApiClient["logout"]>): void {
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.authState.clear();
        void this.router.navigateByUrl("/login");
      },
      error: () => {
        // 401 behandelt der Interceptor; bei anderen Fehlern bleibt die Seite stehen.
      },
    });
  }
}
