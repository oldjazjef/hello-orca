import { HttpErrorResponse } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import type { AdminHost, AdminJob, ServerStatus } from "@orca/protocol";
import { catchError, map, merge, Observable, of, Subject, switchMap, takeWhile, timer } from "rxjs";
import { PageHeader } from "../ui/page-header";
import { EmbeddingsCard } from "./embeddings-card";
import { UpdateCard } from "./update-card";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { JOB_STATUS_LABELS } from "../chat/job-labels";
import { hostStatusLabel, POLICY_LABELS, RUNNER_STATE_LABELS } from "../host/host-labels";
import { t } from "../i18n/i18n";
import { formatBytes, formatDateTime, formatDuration, formatUptime } from "./admin-format";

/** Result of a fetch: data, missing permission (403) or another error. */
type LoadResult =
  | { readonly kind: "loaded"; readonly status: ServerStatus }
  | { readonly kind: "forbidden" }
  | { readonly kind: "error"; readonly message: string };

/** Display state; on an error after a successful load the last data stays. */
type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "loaded"; readonly status: ServerStatus; readonly refreshError: string | null };

const REFRESH_MS = 5000;

/** Server status for instance admins: info and counters, jobs and hosts with runners; refreshes every 5 seconds. */
@Component({
  selector: "orca-admin-page",
  imports: [RouterLink, PageHeader, UpdateCard, EmbeddingsCard],
  host: { class: "page" },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-page-header [heading]="t('admin.page.heading')" [eyebrow]="t('admin.page.eyebrow')" [description]="t('admin.page.description')" />
    <nav class="admin-nav" [attr.aria-label]="t('admin.page.sections')">
      <a routerLink="/admin" class="btn btn-sm btn-primary" aria-current="page">{{ t("admin.page.heading") }}</a>
      <a routerLink="/admin/connectors" class="btn btn-sm" data-testid="admin-connectors-link">{{ t("admin.connectors.heading") }}</a>
    </nav>
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status" class="muted">{{ t("admin.page.loading") }}</p>
      }
      @case ("forbidden") {
        <p role="alert" class="error" data-testid="admin-forbidden">
          {{ t("admin.page.forbidden") }}
        </p>
      }
      @case ("error") {
        <p role="alert" class="error" data-testid="admin-error">{{ current.message }}</p>
        <button type="button" (click)="refresh()">{{ t("admin.page.refresh") }}</button>
      }
      @case ("loaded") {
        @let status = current.status;
        <div class="inline-actions">
          <button type="button" class="btn btn-sm" (click)="refresh()" data-testid="admin-refresh">{{ t("admin.page.refresh") }}</button>
          <span class="hint">{{ t("admin.page.autoRefresh") }}</span>
        </div>
        @if (current.refreshError; as message) {
          <p class="field-error" role="alert" data-testid="admin-refresh-error">{{ message }}</p>
        }

        <h2 class="gap">{{ t("admin.update.heading") }}</h2>
        <orca-update-card />

        <h2 class="gap">{{ t("external.embeddings.heading") }}</h2>
        <orca-embeddings-card />

        <h2 class="gap">{{ t("admin.page.infoHeading") }}</h2>
        <div class="tiles" data-testid="admin-tiles">
          <div class="card tile"><span class="tile-label">{{ t("admin.page.tiles.version") }}</span><strong data-testid="tile-version">{{ status.info.version }}</strong></div>
          <div class="card tile"><span class="tile-label">{{ t("admin.page.tiles.uptime") }}</span><strong data-testid="tile-uptime">{{ uptime(status) }}</strong></div>
          <div class="card tile"><span class="tile-label">{{ t("admin.page.tiles.started") }}</span><strong>{{ dateTime(status.info.startedAt) }}</strong></div>
          <div class="card tile"><span class="tile-label">{{ t("admin.page.tiles.nodeJs") }}</span><strong>{{ status.info.nodeVersion }}</strong></div>
          <div class="card tile">
            <span class="tile-label">{{ t("admin.page.tiles.database") }}</span>
            <strong data-testid="tile-database" [class.bad]="!status.info.database.ok">{{ databaseText(status) }}</strong>
          </div>
          <div class="card tile"><span class="tile-label">{{ t("admin.page.tiles.databaseSize") }}</span><strong>{{ bytes(status.info.database.sizeBytes) }}</strong></div>
          <div class="card tile"><span class="tile-label">{{ t("admin.page.tiles.users") }}</span><strong data-testid="tile-users">{{ status.counts.users }}</strong></div>
          <div class="card tile"><span class="tile-label">{{ t("admin.page.tiles.workspaces") }}</span><strong>{{ status.counts.workspaces }}</strong></div>
          <div class="card tile"><span class="tile-label">{{ t("admin.page.tiles.projects") }}</span><strong>{{ status.counts.projects }}</strong></div>
          <div class="card tile">
            <span class="tile-label">{{ t("admin.page.tiles.hostsOnline") }}</span>
            <strong data-testid="tile-hosts">{{ status.counts.hosts.online }} / {{ status.counts.hosts.total }}</strong>
          </div>
          <div class="card tile">
            <span class="tile-label">{{ t("admin.page.tiles.jobs24h") }}</span>
            <strong data-testid="tile-jobs-24h">{{ t("admin.page.jobs24h", { finished: status.counts.jobsLast24h.finished, failed: status.counts.jobsLast24h.failed }) }}</strong>
          </div>
        </div>
        <p data-testid="runner-counts">
          {{ t("admin.page.runnerCounts", { running: status.counts.runners.running, starting: status.counts.runners.starting, stopped: status.counts.runners.stopped, failed: status.counts.runners.failed }) }}
        </p>
        <p data-testid="job-counts">
          {{
            t("admin.page.jobCounts", {
              queued: status.counts.jobs.queued,
              assigned: status.counts.jobs.assigned,
              running: status.counts.jobs.running,
              waiting: status.counts.jobs.waiting_for_input,
              succeeded: status.counts.jobs.succeeded,
              failed: status.counts.jobs.failed,
              cancelled: status.counts.jobs.cancelled
            })
          }}
        </p>

        <h2 class="gap">{{ t("admin.page.jobsHeading") }}</h2>
        <h3>{{ t("admin.page.activeJobs") }}</h3>
        @if (status.activeJobs.length === 0) {
          <p data-testid="no-active-jobs">{{ t("admin.page.noActiveJobs") }}</p>
        } @else {
          <div class="table-wrap">
            <table data-testid="active-jobs">
              <thead>
                <tr><th>{{ t("admin.page.columns.job") }}</th><th>{{ t("admin.page.columns.status") }}</th><th>{{ t("admin.page.columns.agent") }}</th><th>{{ t("admin.page.columns.project") }}</th><th>{{ t("admin.page.columns.hostRunner") }}</th><th>{{ t("admin.page.columns.created") }}</th><th>{{ t("admin.page.columns.started") }}</th></tr>
              </thead>
              <tbody>
                @for (job of status.activeJobs; track job.id) {
                  <tr>
                    <td>#{{ job.number }}</td>
                    <td><span class="badge" [class]="'badge job-' + job.status">{{ jobStatus(job) }}</span></td>
                    <td>{{ job.agentName }} <small>&#64;{{ job.agentHandle }}</small></td>
                    <td>
                      <a [routerLink]="['/w', job.workspaceId, 'p', job.projectId]">{{ job.projectName }}</a>
                      <small>({{ job.workspaceName }})</small>
                    </td>
                    <td>{{ job.hostName ?? "–" }}</td>
                    <td>{{ dateTime(job.createdAt) }}</td>
                    <td>{{ dateTime(job.startedAt) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
        <h3>{{ t("admin.page.recentJobs") }}</h3>
        @if (status.recentJobs.length === 0) {
          <p data-testid="no-recent-jobs">{{ t("admin.page.noRecentJobs") }}</p>
        } @else {
          <div class="table-wrap">
            <table data-testid="recent-jobs">
              <thead>
                <tr><th>{{ t("admin.page.columns.job") }}</th><th>{{ t("admin.page.columns.status") }}</th><th>{{ t("admin.page.columns.agent") }}</th><th>{{ t("admin.page.columns.project") }}</th><th>{{ t("admin.page.columns.finished") }}</th><th>{{ t("admin.page.columns.duration") }}</th></tr>
              </thead>
              <tbody>
                @for (job of status.recentJobs; track job.id) {
                  <tr>
                    <td>#{{ job.number }}</td>
                    <td><span class="badge" [class]="'badge job-' + job.status">{{ jobStatus(job) }}</span></td>
                    <td>{{ job.agentName }} <small>&#64;{{ job.agentHandle }}</small></td>
                    <td>
                      <a [routerLink]="['/w', job.workspaceId, 'p', job.projectId]">{{ job.projectName }}</a>
                      <small>({{ job.workspaceName }})</small>
                    </td>
                    <td>{{ dateTime(job.finishedAt) }}</td>
                    <td>{{ duration(job) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }

        <h2 class="gap">{{ t("admin.page.hostsHeading") }}</h2>
        @if (status.hosts.length === 0) {
          <p data-testid="no-hosts">{{ t("admin.page.noHosts") }}</p>
        } @else {
          @for (host of status.hosts; track host.id) {
            <section class="card host" data-testid="admin-host">
              <h3>
                {{ host.name }}
                <span class="badge" [class]="'badge host-' + host.status" data-testid="host-badge">{{ hostLabel(host) }}</span>
              </h3>
              <p class="hint">
                {{
                  t("admin.page.hostInfo", {
                    workspace: host.workspaceName,
                    owner: host.ownerName,
                    lastSeen: dateTime(host.lastSeenAt),
                    version: host.version ?? "–",
                    runners: host.runners.length,
                    max: host.maxRunners
                  })
                }}
              </p>
              @if (host.runners.length === 0) {
                <p>{{ t("admin.page.noActiveRunner") }}</p>
              } @else {
                <div class="table-wrap">
                  <table data-testid="host-runners">
                    <thead>
                      <tr><th>{{ t("admin.page.columns.project") }}</th><th>{{ t("admin.page.columns.state") }}</th><th>{{ t("admin.page.columns.policy") }}</th><th>{{ t("admin.page.columns.currentJob") }}</th><th>{{ t("admin.page.columns.lastHeartbeat") }}</th></tr>
                    </thead>
                    <tbody>
                      @for (runner of host.runners; track runner.id) {
                        <tr>
                          <td><a [routerLink]="['/w', host.workspaceId, 'p', runner.projectId]">{{ runner.projectName }}</a></td>
                          <td>
                            <span class="badge" [class]="'badge runner-' + runner.state">{{ runnerState(runner.state) }}</span>
                            @if (runner.error; as error) {
                              <small class="error">{{ error }}</small>
                            }
                          </td>
                          <td>{{ policy(runner.policy) }}</td>
                          <td>
                            @if (runner.currentJob; as job) {
                              #{{ job.number }} ({{ jobLabel(job.status) }})
                            } @else {
                              –
                            }
                          </td>
                          <td>{{ dateTime(runner.lastHeartbeatAt) }}</td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
              }
            </section>
          }
        }
      }
    }
  `,
  styles: `
    .admin-nav {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
    h2.gap {
      margin-block-start: var(--stack-gap);
    }
    :host {
      gap: var(--stack-gap);
    }
    .tiles {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr));
      gap: var(--stack-gap);
    }
    .tile {
      display: flex;
      flex-direction: column;
      gap: var(--spacing);
      padding: calc(var(--spacing) * 4);
    }
    .tile strong {
      font-size: var(--text-lg);
    }
    .tile-label {
      font-size: var(--text-sm);
      color: var(--muted-foreground);
    }
    .bad,
    .error {
      color: var(--destructive);
    }
    .host {
      display: grid;
      gap: calc(var(--spacing) * 3);
      margin-block-start: var(--stack-gap);
    }
    .host h3 {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .badge {
      display: inline-block;
      padding: 0.0625rem 0.625rem;
      border-radius: var(--pill-radius);
      font-size: var(--text-xs);
      font-weight: 600;
      background: var(--neutral-bg);
      color: var(--neutral-fg);
    }
    .host-online,
    .runner-running,
    .job-succeeded {
      background: var(--success-bg);
      color: var(--success-fg);
    }
    .host-paused,
    .runner-starting,
    .job-queued,
    .job-assigned,
    .job-waiting_for_input {
      background: var(--warning-bg);
      color: var(--warning-fg);
    }
    .runner-failed,
    .job-failed {
      background: var(--danger-bg);
      color: var(--danger-fg);
    }
    .job-running {
      background: var(--info-bg);
      color: var(--info-fg);
    }
  `,
})
export class AdminPage {
  protected readonly t = t;
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly manualRefresh = new Subject<void>();

  protected readonly state = signal<PageState>({ kind: "loading" });

  constructor() {
    // On open and every 5 seconds afterwards (or via the button); fetching ends with the page or on 403.
    merge(timer(0, REFRESH_MS), this.manualRefresh)
      .pipe(
        switchMap(() => this.load()),
        takeWhile((result) => result.kind !== "forbidden", true),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((result) => {
        this.apply(result);
      });
  }

  protected refresh(): void {
    this.manualRefresh.next();
  }

  protected uptime(status: ServerStatus): string {
    return formatUptime(status.info.uptimeSeconds);
  }

  protected databaseText(status: ServerStatus): string {
    const { database } = status.info;
    return database.ok ? t("admin.page.databaseOk", { latency: database.latencyMs ?? "–" }) : t("admin.page.databaseDown");
  }

  protected bytes(value: number | null): string {
    return formatBytes(value);
  }

  protected dateTime(iso: string | null): string {
    return formatDateTime(iso);
  }

  protected duration(job: AdminJob): string {
    return formatDuration(job.durationMs);
  }

  protected jobStatus(job: AdminJob): string {
    return JOB_STATUS_LABELS[job.status];
  }

  protected jobLabel(status: AdminJob["status"]): string {
    return JOB_STATUS_LABELS[status];
  }

  protected hostLabel(host: AdminHost): string {
    return hostStatusLabel({ status: host.status, activeRunners: host.runners.length, maxRunners: host.maxRunners });
  }

  protected runnerState(state: keyof typeof RUNNER_STATE_LABELS): string {
    return RUNNER_STATE_LABELS[state];
  }

  protected policy(policy: keyof typeof POLICY_LABELS): string {
    return POLICY_LABELS[policy];
  }

  private load(): Observable<LoadResult> {
    return this.api.getServerStatus().pipe(
      map((status): LoadResult => ({ kind: "loaded", status })),
      catchError((error: unknown) =>
        of<LoadResult>(
          error instanceof HttpErrorResponse && error.status === 403
            ? { kind: "forbidden" }
            : { kind: "error", message: apiErrorMessage(error, t("admin.page.loadFailed")) },
        ),
      ),
    );
  }

  private apply(result: LoadResult): void {
    const current = this.state();
    if (result.kind === "loaded") {
      this.state.set({ kind: "loaded", status: result.status, refreshError: null });
    } else if (result.kind === "forbidden") {
      this.state.set({ kind: "forbidden" });
    } else if (current.kind === "loaded") {
      this.state.set({ ...current, refreshError: result.message });
    } else {
      this.state.set({ kind: "error", message: result.message });
    }
  }
}
