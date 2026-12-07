import { ChangeDetectionStrategy, Component, effect, inject } from "@angular/core";
import { RouterOutlet } from "@angular/router";
import { AuthState } from "./auth/auth-state";
import { ThemeService } from "./ui/theme";
import { WorkspaceState } from "./workspace/workspace-state";

/** Wurzel: nur der Router-Ausgang. Den Rahmen mit Seitenleiste bringt `AppShell` für die angemeldeten Seiten. */
@Component({
  selector: "orca-root",
  imports: [RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<router-outlet />`,
})
export class App {
  private readonly authState = inject(AuthState);
  private readonly workspaceState = inject(WorkspaceState);

  constructor() {
    // Das Erscheinungsbild gilt schon auf Anmelde- und Einrichtungsseiten.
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
