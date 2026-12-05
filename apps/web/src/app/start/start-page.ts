import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { Router } from "@angular/router";
import type { WorkspaceSummary } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { AuthState } from "../auth/auth-state";
import { HealthStatus } from "../health/health-status";

const ROLE_LABELS: Record<WorkspaceSummary["role"], string> = { owner: "Owner", admin: "Admin", member: "Mitglied" };

type WorkspacesState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspaces: readonly WorkspaceSummary[] };

@Component({
  selector: "orca-start-page",
  imports: [HealthStatus],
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
              <li>{{ workspace.name }} <small>({{ roleLabel(workspace.role) }})</small></li>
            }
          </ul>
        }
      }
    }
    <h2>Systemstatus</h2>
    <orca-health-status />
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
  protected readonly workspaces = signal<WorkspacesState>({ kind: "loading" });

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
