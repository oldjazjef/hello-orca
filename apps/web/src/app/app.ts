import { ChangeDetectionStrategy, Component, effect, inject } from "@angular/core";
import { RouterOutlet } from "@angular/router";
import { AuthState } from "./auth/auth-state";
import { ImageViewer } from "./ui/image-viewer";
import { ThemeService } from "./ui/theme";
import { WorkspaceState } from "./workspace/workspace-state";

/** Root: the router outlet and the app-wide full-screen image viewer. `AppShell` brings the frame with the sidebar for the signed-in pages. */
@Component({
  selector: "orca-root",
  imports: [RouterOutlet, ImageViewer],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<router-outlet /><orca-image-viewer />`,
})
export class App {
  private readonly authState = inject(AuthState);
  private readonly workspaceState = inject(WorkspaceState);

  constructor() {
    // The appearance already applies on the sign-in and setup pages.
    inject(ThemeService);
    effect(() => {
      if (this.authState.user() === undefined) {
        this.workspaceState.clear();
      } else {
        this.workspaceState.load();
      }
    });
  }
}
