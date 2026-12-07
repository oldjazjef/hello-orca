import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { HealthResponse } from "@orca/protocol";
import { ApiClient } from "../api/api-client";

type HealthState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly health: HealthResponse };

@Component({
  selector: "orca-health-status",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status">Status wird geladen …</p>
      }
      @case ("error") {
        <p role="alert" class="error">Der Server ist nicht erreichbar oder antwortet fehlerhaft.</p>
        <button type="button" (click)="load()">Erneut versuchen</button>
      }
      @case ("loaded") {
        <dl>
          <dt>Server</dt>
          <dd data-testid="server-status">{{ current.health.status === "ok" ? "läuft" : "Fehler" }}</dd>
          <dt>Datenbank</dt>
          <dd data-testid="database-status">{{ current.health.details["database"]?.status === "up" ? "verbunden" : "nicht erreichbar" }}</dd>
        </dl>
      }
    }
  `,
  styles: `
    .error {
      color: var(--destructive);
    }
    dt {
      font-weight: 600;
    }
    dd {
      margin: 0 0 0.75rem;
    }
  `,
})
export class HealthStatus {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly state = signal<HealthState>({ kind: "loading" });

  constructor() {
    this.load();
  }

  protected load(): void {
    this.state.set({ kind: "loading" });
    this.api
      .getHealth()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (health) => {
          this.state.set({ kind: "loaded", health });
        },
        error: () => {
          this.state.set({ kind: "error" });
        },
      });
  }
}
