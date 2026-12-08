import { HttpErrorResponse } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import type { AdminHost, AdminJob, ServerStatus } from "@orca/protocol";
import { catchError, map, merge, Observable, of, Subject, switchMap, takeWhile, timer } from "rxjs";
import { PageHeader } from "../ui/page-header";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { JOB_STATUS_LABELS } from "../chat/job-labels";
import { hostStatusLabel, POLICY_LABELS, RUNNER_STATE_LABELS } from "../host/host-labels";
import { formatBytes, formatDateTime, formatDuration, formatUptime } from "./admin-format";

/** Ergebnis eines Abrufs: Daten, fehlende Berechtigung (403) oder ein anderer Fehler. */
type LoadResult =
  | { readonly kind: "loaded"; readonly status: ServerStatus }
  | { readonly kind: "forbidden" }
  | { readonly kind: "error"; readonly message: string };

/** Anzeigezustand; bei einem Fehler nach erfolgreichem Laden bleiben die letzten Daten stehen. */
type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "loaded"; readonly status: ServerStatus; readonly refreshError: string | null };

const REFRESH_MS = 5000;

/** Server-Status für Instanz-Admins: Info und Zähler, Jobs sowie Hosts mit Runnern; aktualisiert sich alle 5 Sekunden. */
@Component({
  selector: "orca-admin-page",
  imports: [RouterLink, PageHeader],
  host: { class: "page" },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-page-header heading="Server-Status" eyebrow="Instanz" description="Zustand, Jobs und Hosts dieser hello-orca-Instanz." />
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status" class="muted">Status wird geladen …</p>
      }
      @case ("forbidden") {
        <p role="alert" class="error" data-testid="admin-forbidden">
          Die Server-Status-Seite ist nur für Instanz-Admins zugänglich. Ihnen fehlt dafür die Berechtigung.
        </p>
      }
      @case ("error") {
        <p role="alert" class="error" data-testid="admin-error">{{ current.message }}</p>
        <button type="button" (click)="refresh()">Aktualisieren</button>
      }
      @case ("loaded") {
        @let status = current.status;
        <div class="inline-actions">
          <button type="button" class="btn btn-sm" (click)="refresh()" data-testid="admin-refresh">Aktualisieren</button>
          <span class="hint">Aktualisiert sich alle 5 Sekunden.</span>
        </div>
        @if (current.refreshError; as message) {
          <p class="field-error" role="alert" data-testid="admin-refresh-error">{{ message }}</p>
        }

        <h2 class="gap">Info und Statistik</h2>
        <div class="tiles" data-testid="admin-tiles">
          <div class="card tile"><span class="tile-label">Version</span><strong data-testid="tile-version">{{ status.info.version }}</strong></div>
          <div class="card tile"><span class="tile-label">Laufzeit</span><strong data-testid="tile-uptime">{{ uptime(status) }}</strong></div>
          <div class="card tile"><span class="tile-label">Gestartet</span><strong>{{ dateTime(status.info.startedAt) }}</strong></div>
          <div class="card tile"><span class="tile-label">Node.js</span><strong>{{ status.info.nodeVersion }}</strong></div>
          <div class="card tile">
            <span class="tile-label">Datenbank</span>
            <strong data-testid="tile-database" [class.bad]="!status.info.database.ok">{{ databaseText(status) }}</strong>
          </div>
          <div class="card tile"><span class="tile-label">Datenbankgrösse</span><strong>{{ bytes(status.info.database.sizeBytes) }}</strong></div>
          <div class="card tile"><span class="tile-label">Benutzer</span><strong data-testid="tile-users">{{ status.counts.users }}</strong></div>
          <div class="card tile"><span class="tile-label">Workspaces</span><strong>{{ status.counts.workspaces }}</strong></div>
          <div class="card tile"><span class="tile-label">Projekte</span><strong>{{ status.counts.projects }}</strong></div>
          <div class="card tile">
            <span class="tile-label">Hosts online</span>
            <strong data-testid="tile-hosts">{{ status.counts.hosts.online }} / {{ status.counts.hosts.total }}</strong>
          </div>
          <div class="card tile">
            <span class="tile-label">Jobs (24 Std.)</span>
            <strong data-testid="tile-jobs-24h">{{ status.counts.jobsLast24h.finished }} beendet, {{ status.counts.jobsLast24h.failed }} fehlgeschlagen</strong>
          </div>
        </div>
        <p data-testid="runner-counts">
          Runner: {{ status.counts.runners.running }} laufend, {{ status.counts.runners.starting }} startend,
          {{ status.counts.runners.stopped }} gestoppt, {{ status.counts.runners.failed }} fehlgeschlagen.
        </p>
        <p data-testid="job-counts">
          Jobs: {{ status.counts.jobs.queued }} wartend, {{ status.counts.jobs.assigned }} zugewiesen, {{ status.counts.jobs.running }} laufend,
          {{ status.counts.jobs.waiting_for_input }} wartend auf Antwort, {{ status.counts.jobs.succeeded }} erfolgreich,
          {{ status.counts.jobs.failed }} fehlgeschlagen, {{ status.counts.jobs.cancelled }} abgebrochen.
        </p>

        <h2 class="gap">Jobs</h2>
        <h3>Aktive Jobs</h3>
        @if (status.activeJobs.length === 0) {
          <p data-testid="no-active-jobs">Zurzeit ist kein Job aktiv.</p>
        } @else {
          <div class="table-wrap">
            <table data-testid="active-jobs">
              <thead>
                <tr><th>Job</th><th>Status</th><th>Agent</th><th>Projekt</th><th>Host / Runner</th><th>Erstellt</th><th>Gestartet</th></tr>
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
        <h3>Zuletzt beendete Jobs</h3>
        @if (status.recentJobs.length === 0) {
          <p data-testid="no-recent-jobs">Es wurden noch keine Jobs beendet.</p>
        } @else {
          <div class="table-wrap">
            <table data-testid="recent-jobs">
              <thead>
                <tr><th>Job</th><th>Status</th><th>Agent</th><th>Projekt</th><th>Beendet</th><th>Dauer</th></tr>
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

        <h2 class="gap">Hosts und Runner</h2>
        @if (status.hosts.length === 0) {
          <p data-testid="no-hosts">Es sind keine Hosts verbunden.</p>
        } @else {
          @for (host of status.hosts; track host.id) {
            <section class="card host" data-testid="admin-host">
              <h3>
                {{ host.name }}
                <span class="badge" [class]="'badge host-' + host.status" data-testid="host-badge">{{ hostLabel(host) }}</span>
              </h3>
              <p class="hint">
                Workspace {{ host.workspaceName }}, Besitzer {{ host.ownerName }}, zuletzt gesehen {{ dateTime(host.lastSeenAt) }},
                Version {{ host.version ?? "–" }}, Runner {{ host.runners.length }} / {{ host.maxRunners }}
              </p>
              @if (host.runners.length === 0) {
                <p>Kein aktiver Runner.</p>
              } @else {
                <div class="table-wrap">
                  <table data-testid="host-runners">
                    <thead>
                      <tr><th>Projekt</th><th>Zustand</th><th>Richtlinie</th><th>Aktueller Job</th><th>Letzter Herzschlag</th></tr>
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
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly manualRefresh = new Subject<void>();

  protected readonly state = signal<PageState>({ kind: "loading" });

  constructor() {
    // Beim Öffnen und danach alle 5 Sekunden (oder per Knopf); der Abruf endet mit der Seite oder bei 403.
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
    return database.ok ? `ok (${String(database.latencyMs ?? "–")} ms)` : "nicht erreichbar";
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
            : { kind: "error", message: apiErrorMessage(error, "Der Server-Status konnte nicht geladen werden.") },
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
