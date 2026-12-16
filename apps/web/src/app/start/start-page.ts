import { ChangeDetectionStrategy, Component, effect, inject, signal } from "@angular/core";
import { Router } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucidePlus } from "@ng-icons/lucide";
import { AuthState } from "../auth/auth-state";
import { t } from "../i18n/i18n";
import { EmptyState } from "../ui/empty-state";
import { CreateWorkspaceDialog } from "../workspace/create-workspace-dialog";
import { WorkspaceState } from "../workspace/workspace-state";

/**
 * Start page: redirects into the last used (otherwise the first) workspace. Anyone who is in no workspace sees a
 * friendly empty state with "Create workspace".
 */
@Component({
  selector: "orca-start-page",
  imports: [EmptyState, CreateWorkspaceDialog, NgIcon],
  providers: [provideIcons({ lucidePlus })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "page" },
  template: `
    @if (workspaceState.loaded() && workspaceState.workspaces().length === 0) {
      <orca-empty-state
        [heading]="greetingName() === '' ? t('auth.start.welcome') : t('auth.start.welcomeNamed', { name: greetingName() })"
        [description]="t('auth.start.description')"
      >
        <button actions type="button" class="btn btn-primary" data-testid="empty-create-workspace" (click)="creating.set(true)">
          <ng-icon name="lucidePlus" size="16" aria-hidden="true" />{{ t("auth.start.createWorkspace") }}
        </button>
      </orca-empty-state>
    } @else {
      <p role="status" class="muted">{{ t("auth.start.loading") }}</p>
    }
    @if (creating()) {
      <orca-create-workspace-dialog (closed)="creating.set(false)" />
    }
  `,
})
export class StartPage {
  protected readonly t = t;
  private readonly router = inject(Router);
  private readonly authState = inject(AuthState);
  protected readonly workspaceState = inject(WorkspaceState);
  protected readonly creating = signal(false);

  constructor() {
    effect(() => {
      if (!this.workspaceState.loaded()) {
        return;
      }
      const target = this.workspaceState.startWorkspace();
      if (target !== undefined) {
        void this.router.navigate(["/w", target.id], { replaceUrl: true });
      }
    });
  }

  protected greetingName(): string {
    return this.authState.user()?.displayName.split(/\s+/)[0] ?? "";
  }
}
