import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { HealthResponse } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { t } from "../i18n/i18n";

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
        <p role="status">{{ t("ui.health.loading") }}</p>
      }
      @case ("error") {
        <p role="alert" class="error">{{ t("ui.health.unreachable") }}</p>
        <button type="button" (click)="load()">{{ t("ui.health.retry") }}</button>
      }
      @case ("loaded") {
        <dl>
          <dt>{{ t("ui.health.server") }}</dt>
          <dd data-testid="server-status">{{ current.health.status === "ok" ? t("ui.health.serverOk") : t("ui.health.serverError") }}</dd>
          <dt>{{ t("ui.health.database") }}</dt>
          <dd data-testid="database-status">{{ current.health.details["database"]?.status === "up" ? t("ui.health.databaseUp") : t("ui.health.databaseDown") }}</dd>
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
  protected readonly t = t;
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
