import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import type { Runner } from "@orca/protocol";
import { filter } from "rxjs";
import { ApiClient } from "../api/api-client";
import { t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";
import { isActiveRunner } from "./host-labels";

/**
 * Runtime status of the runners in the project header: «Runner running on <host>» or «No runner». Both link to the
 * Runner section in the settings. The state arrives once via REST and then live through the stream.
 */
@Component({
  selector: "orca-runner-status",
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a
      class="status"
      [class.status--on]="active().length > 0"
      routerLink="."
      [queryParams]="{ tab: 'settings', section: 'runner' }"
      queryParamsHandling="merge"
      data-testid="runner-status"
    >
      <span class="status-dot" [class.status-dot--online]="active().length > 0" aria-hidden="true"></span>
      {{ text() }}
    </a>
  `,
  styles: `
    .status {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      font-size: var(--text-sm);
      color: var(--muted-foreground);
      white-space: nowrap;
    }
    .status--on {
      color: var(--success-fg);
    }
  `,
})
export class RunnerStatus {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  protected readonly runners = signal<readonly Runner[]>([]);

  constructor() {
    effect((onCleanup) => {
      const workspaceId = this.workspaceId();
      const projectId = this.projectId();
      untracked(() => {
        const release = this.stream.follow(projectId);
        const live = this.stream.events
          .pipe(filter((event) => event.type === "runnerUpdated" && event.projectId === projectId))
          .subscribe((event) => {
            if (event.type === "runnerUpdated") {
              const updated = event.runner;
              this.runners.update((current) => (current.some((r) => r.id === updated.id) ? current.map((r) => (r.id === updated.id ? updated : r)) : [updated, ...current]));
            }
          });
        this.api
          .listRunners(workspaceId, projectId)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe({
            next: (response) => {
              this.runners.set(response.runners);
            },
            error: () => {
              // Without a state the header shows «No runner»; the Runner section reports the error.
            },
          });
        onCleanup(() => {
          live.unsubscribe();
          release();
        });
      });
    });
  }

  protected active(): readonly Runner[] {
    return this.runners().filter((runner) => isActiveRunner(runner));
  }

  protected text(): string {
    const active = this.active();
    const first = active[0];
    if (first === undefined) {
      return t("host.runnerStatus.none");
    }
    return active.length === 1 ? t("host.runnerStatus.onHost", { host: first.hostName }) : t("host.runnerStatus.many", { count: active.length });
  }
}
