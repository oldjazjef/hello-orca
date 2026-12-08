import { ChangeDetectionStrategy, Component, effect, inject, signal } from "@angular/core";
import { Router } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucidePlus } from "@ng-icons/lucide";
import { AuthState } from "../auth/auth-state";
import { EmptyState } from "../ui/empty-state";
import { CreateWorkspaceDialog } from "../workspace/create-workspace-dialog";
import { WorkspaceState } from "../workspace/workspace-state";

/**
 * Startseite: leitet in den zuletzt verwendeten (sonst den ersten) Workspace. Wer in keinem Workspace ist, sieht einen
 * freundlichen leeren Zustand mit «Workspace erstellen».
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
        [heading]="'Willkommen bei hello-orca' + (greetingName() === '' ? '' : ', ' + greetingName())"
        description="hello-orca ist der Ort, an dem Sie mit KI-Agenten gemeinsam an Projekten arbeiten. Erstellen Sie Ihren ersten Workspace, um loszulegen."
      >
        <button actions type="button" class="btn btn-primary" data-testid="empty-create-workspace" (click)="creating.set(true)">
          <ng-icon name="lucidePlus" size="16" aria-hidden="true" />Workspace erstellen
        </button>
      </orca-empty-state>
    } @else {
      <p role="status" class="muted">Workspaces werden geladen …</p>
    }
    @if (creating()) {
      <orca-create-workspace-dialog (closed)="creating.set(false)" />
    }
  `,
})
export class StartPage {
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
