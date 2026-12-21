import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { type KnowledgeMaintenanceSettings, MAINTENANCE_INTERVAL_DAYS_MAX } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { formatDateTime, t } from "../i18n/i18n";
import { Toasts } from "../ui/toasts";
import { KnowledgeConnectorsApi } from "./knowledge-connectors-api";
import { boundedInt } from "./knowledge-source-model";

/**
 * "Wissenspflege": an opt-in job that checks approved entries against their sources and flags the ones that are probably
 * outdated. Owners and admins switch it on, set the interval in days and start a run; everybody sees the last run.
 */
@Component({
  selector: "orca-knowledge-maintenance",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <section class="card care" aria-labelledby="knowledge-maintenance-heading" data-testid="knowledge-maintenance">
      <div class="head">
        <div>
          <h3 id="knowledge-maintenance-heading">{{ t("knowledge.maintenance.heading") }}</h3>
          <p class="hint">{{ t("knowledge.maintenance.description") }}</p>
        </div>
        @if (settings(); as current) {
          <label class="switch">
            <input type="checkbox" role="switch" [checked]="current.enabled" [disabled]="!canManage() || busy()" (change)="toggle($event)" data-testid="maintenance-enabled" />
            {{ current.enabled ? t("knowledge.maintenance.on") : t("knowledge.maintenance.off") }}
          </label>
        }
      </div>
      @if (settings(); as current) {
        <div class="row">
          <label>
            {{ t("knowledge.maintenance.interval") }}
            <span class="interval">
              <input type="number" min="1" [max]="maxDays" [value]="current.intervalDays" [disabled]="!canManage() || busy()" (change)="setInterval($event)" data-testid="maintenance-interval" />
              {{ t("knowledge.maintenance.days") }}
            </span>
          </label>
          <dl class="facts">
            <dt>{{ t("knowledge.maintenance.lastRun") }}</dt>
            <dd data-testid="maintenance-last">
              @if (current.lastRunAt; as at) {
                {{ time(at) }}
                @if (current.lastJobId !== null && current.lastJobNumber !== null) {
                  ·
                  <a [routerLink]="['/w', workspaceId(), 'p', projectId()]" [queryParams]="{ tab: 'chat', job: current.lastJobId, view: null, entry: null }" queryParamsHandling="merge">{{ t("knowledge.sources.openJob", { number: current.lastJobNumber }) }}</a>
                }
              } @else {
                <span class="hint">{{ t("knowledge.maintenance.never") }}</span>
              }
            </dd>
            <dt>{{ t("knowledge.maintenance.flagged") }}</dt>
            <dd data-testid="maintenance-flagged">
              @if (current.flaggedCount > 0) {
                <a [routerLink]="['/w', workspaceId(), 'p', projectId()]" [queryParams]="{ tab: 'knowledge', view: null, entry: null, flagged: '1' }" queryParamsHandling="merge" data-testid="maintenance-show-flagged">{{ t("knowledge.maintenance.flaggedCount", { count: current.flaggedCount }) }}</a>
              } @else {
                <span class="hint">{{ t("knowledge.maintenance.noneFlagged") }}</span>
              }
            </dd>
          </dl>
        </div>
        @if (canManage()) {
          <div class="inline-actions">
            <button type="button" class="btn" [disabled]="running()" (click)="run()" data-testid="maintenance-run">{{ running() ? t("knowledge.maintenance.running") : t("knowledge.maintenance.runNow") }}</button>
            <span class="hint">{{ t("knowledge.maintenance.runAs") }}</span>
          </div>
        } @else {
          <p class="hint">{{ t("knowledge.maintenance.adminOnly") }}</p>
        }
      } @else if (error() === null) {
        <p class="hint" role="status">{{ t("knowledge.list.loading") }}</p>
      }
      @if (error(); as message) {
        <p class="field-error" role="alert" data-testid="maintenance-error">{{ message }}</p>
      }
    </section>
  `,
  styles: `
    .care {
      display: grid;
      gap: calc(var(--spacing) * 3);
    }
    .head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: calc(var(--spacing) * 3);
    }
    .head h3 {
      font-size: var(--text-base);
    }
    .head p {
      margin: 0;
      max-inline-size: 46rem;
    }
    .switch {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      font-weight: 600;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      gap: calc(var(--spacing) * 6);
    }
    label {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .switch {
      display: flex;
    }
    .interval {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .interval input {
      inline-size: 5.5rem;
    }
    .facts {
      display: grid;
      grid-template-columns: max-content minmax(0, 1fr);
      gap: calc(var(--spacing) * 1.5) calc(var(--spacing) * 4);
      margin: 0;
      font-size: var(--text-sm);
    }
    .facts dt {
      color: var(--muted-foreground);
    }
    .facts dd {
      margin: 0;
    }
  `,
})
export class KnowledgeMaintenance implements OnInit {
  private readonly api = inject(KnowledgeConnectorsApi);
  private readonly toasts = inject(Toasts);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly canManage = input(false);
  /** Settings changed or a run started. */
  readonly changed = output();

  protected readonly t = t;
  protected readonly maxDays = MAINTENANCE_INTERVAL_DAYS_MAX;
  protected readonly settings = signal<KnowledgeMaintenanceSettings | undefined>(undefined);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly running = signal(false);

  ngOnInit(): void {
    this.load();
  }

  /** Loads the settings again (the parent calls this on realtime events). */
  load(): void {
    this.api
      .getMaintenance(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.settings.set(settings);
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("knowledge.maintenance.loadFailed")));
        },
      });
  }

  protected time(iso: string): string {
    return formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" });
  }

  private save(request: { enabled?: boolean; intervalDays?: number }): void {
    this.busy.set(true);
    this.error.set(null);
    this.api
      .updateMaintenance(this.workspaceId(), this.projectId(), request)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.busy.set(false);
          this.settings.set(settings);
          this.changed.emit();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.maintenance.saveFailed")));
        },
      });
  }

  protected toggle(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      this.save({ enabled: target.checked });
    }
  }

  protected setInterval(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      const days = boundedInt(target.value, 1, MAINTENANCE_INTERVAL_DAYS_MAX, this.settings()?.intervalDays ?? 7);
      target.value = String(days);
      this.save({ intervalDays: days });
    }
  }

  protected run(): void {
    this.running.set(true);
    this.error.set(null);
    this.api
      .runMaintenance(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.running.set(false);
          if (result.jobId !== null && result.jobNumber !== null) {
            this.toasts.show(t("knowledge.maintenance.started", { number: result.jobNumber, count: result.candidates }), {
              label: t("knowledge.sources.openJob", { number: result.jobNumber }),
              commands: ["/w", this.workspaceId(), "p", this.projectId()],
              queryParams: { tab: "chat", job: result.jobId },
            });
          } else {
            this.toasts.show(t("knowledge.maintenance.nothingToCheck"));
          }
          this.load();
          this.changed.emit();
        },
        error: (error: unknown) => {
          this.running.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.maintenance.runFailed")));
        },
      });
  }
}
