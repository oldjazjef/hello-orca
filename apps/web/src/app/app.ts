import { ChangeDetectionStrategy, Component, effect, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router, RouterLink, RouterOutlet } from "@angular/router";
import { filter, map } from "rxjs";
import { AuthState } from "./auth/auth-state";
import { WorkspaceState, workspaceIdFromUrl } from "./workspace/workspace-state";

@Component({
  selector: "orca-root",
  imports: [RouterOutlet, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="header">
      <a class="brand" routerLink="/"><img class="brand-logo" src="favicon.svg" alt="" width="28" height="28" />Orca</a>
      @if (authState.user() !== undefined) {
        <label for="workspace-switcher">Workspace</label>
        <select id="workspace-switcher" #picker (change)="switchTo(picker.value)" data-testid="workspace-switcher">
          <option value="" [selected]="currentId() === undefined">Workspace wählen …</option>
          @for (workspace of workspaceState.workspaces(); track workspace.id) {
            <option [value]="workspace.id" [selected]="workspace.id === currentId()">{{ workspace.name }}</option>
          }
        </select>
      }
    </header>
    <main class="content"><router-outlet /></main>
  `,
  styles: `
    .header {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      padding: 0.75rem 1.5rem;
      background: #0b3d5c;
      color: #fff;
    }
    .brand {
      color: #fff;
      font-size: 1.25rem;
      font-weight: 600;
      text-decoration: none;
      margin-right: auto;
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
    }
    .brand-logo {
      display: block;
    }
    .content {
      max-width: 48rem;
      margin: 0 auto;
      padding: 1.5rem;
    }
  `,
})
export class App {
  private readonly router = inject(Router);
  protected readonly authState = inject(AuthState);
  protected readonly workspaceState = inject(WorkspaceState);

  protected readonly currentId = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => workspaceIdFromUrl(event.urlAfterRedirects)),
    ),
    { initialValue: undefined },
  );

  constructor() {
    effect(() => {
      if (this.authState.user() === undefined) {
        this.workspaceState.clear();
      } else {
        this.workspaceState.load();
      }
    });
  }

  protected switchTo(workspaceId: string): void {
    void this.router.navigate(workspaceId === "" ? ["/"] : ["/w", workspaceId]);
  }
}
