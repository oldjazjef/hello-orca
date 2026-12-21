import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FormsModule } from "@angular/forms";
import { type Host, type Runner, RunnerPolicy } from "@orca/protocol";
import { catchError, filter, forkJoin, of, startWith, Subscription, switchMap, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { ProjectStream } from "../realtime/project-stream";
import { FormField } from "../ui/form-field";
import { t } from "../i18n/i18n";
import { WorkspaceState } from "../workspace/workspace-state";
import { Pill, type PillVariant } from "../ui/pill";
import { ALL_POLICIES, isActiveRunner, POLICY_LABELS, RUNNER_STATE_LABELS, startableHosts, withNewRunner } from "./host-labels";

interface Loaded {
  readonly hosts: readonly Host[];
  readonly runners: readonly Runner[];
}

const REFRESH_MS = 5000;

/** Runners of a project (FR-RUN-01/05): visible to everyone with their policy, start/change only on own hosts and runners, owners and admins may also stop. */
@Component({
  selector: "orca-runner-section",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, Pill, FormField],
  template: `
    <section class="stack" aria-labelledby="runner-heading">
      <div>
        <h2 id="runner-heading">{{ t("host.runner.heading") }}</h2>
        <p class="hint">{{ t("host.runner.intro") }}</p>
      </div>
      @if (actionError(); as message) {
        <p class="field-error" role="alert" data-testid="runner-error">{{ message }}</p>
      }
      @let current = data();
      @if (current === null) {
        <p role="status" class="hint">{{ t("host.runner.loading") }}</p>
      } @else {
        @if (current.runners.length === 0) {
          <p class="card card--dashed hint">{{ t("host.runner.none") }}</p>
        } @else {
          <div class="table-wrap">
            <table data-testid="runner-list">
              <thead>
                <tr><th scope="col">{{ t("host.runner.columns.host") }}</th><th scope="col">{{ t("host.runner.columns.owner") }}</th><th scope="col">{{ t("host.runner.columns.state") }}</th><th scope="col">{{ t("host.runner.columns.policy") }}</th><th scope="col"><span class="sr-only">{{ t("host.runner.columns.actions") }}</span></th></tr>
              </thead>
              <tbody>
                @for (runner of current.runners; track runner.id) {
                  <tr>
                    <td>{{ runner.hostName }}</td>
                    <td>{{ runner.ownerName }}</td>
                    <td>
                      <orca-pill [variant]="stateVariant(runner)">{{ stateLabel(runner) }}</orca-pill>
                      @if (runner.error !== null) {
                        <small class="hint"> {{ runner.error }}</small>
                      }
                    </td>
                    <td>
                      @if (isOwn(runner)) {
                        <select #policy [attr.aria-label]="t('host.runner.policyOn', { host: runner.hostName })" (change)="changePolicy(runner, policy.value)">
                          @for (option of policies; track option) {
                            <option [value]="option" [selected]="option === runner.policy">{{ policyLabel(option) }}</option>
                          }
                        </select>
                      } @else {
                        {{ policyLabel(runner.policy) }}
                      }
                    </td>
                    <td class="end">
                      @if ((isOwn(runner) || canManage()) && isActive(runner)) {
                        <button type="button" class="btn btn-sm" (click)="stop(runner)">{{ t("host.runner.stop") }}</button>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }

        <div class="card">
          <h3>{{ t("host.runner.startHeading") }}</h3>
          @if (startable().length === 0) {
            <p class="hint" data-testid="no-host">
              {{ t("host.runner.noHost") }}
            </p>
          } @else {
            <form class="form" (submit)="start($event)">
              <orca-form-field [label]="t('host.runner.hostLabel')" inputId="runner-host">
                <select id="runner-host" [ngModel]="selectedHostId()" (ngModelChange)="selectedHostId.set($event)" name="host">
                  @for (host of startable(); track host.id) {
                    <option [value]="host.id">{{ host.name }} ({{ host.activeRunners }} / {{ host.maxRunners }})</option>
                  }
                </select>
              </orca-form-field>
              <div class="save-bar">
                <button type="submit" class="btn btn-primary" [disabled]="starting()">{{ t("host.runner.start") }}</button>
              </div>
            </form>
          }
        </div>
      }
    </section>
  `,
  styles: `
    .card {
      display: grid;
      gap: var(--stack-gap);
    }
    .end {
      text-align: end;
    }
  `,
})
export class RunnerSection {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly authState = inject(AuthState);
  private readonly workspaceState = inject(WorkspaceState);
  private readonly stream = inject(ProjectStream);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  protected readonly t = t;
  protected readonly policies = ALL_POLICIES;
  protected readonly data = signal<Loaded | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly starting = signal(false);
  protected readonly selectedHostId = signal<string>("");
  private poller: Subscription | undefined;

  constructor() {
    effect((onCleanup) => {
      const workspaceId = this.workspaceId();
      const projectId = this.projectId();
      untracked(() => {
        // Runner changes arrive live through the stream; the hosts (no event) keep being polled.
        const release = this.stream.follow(projectId);
        const live = this.stream.events
          .pipe(filter((event) => event.type === "runnerUpdated" && event.projectId === projectId))
          .subscribe((event) => {
            if (event.type === "runnerUpdated") {
              const updated = event.runner;
              this.refresh((loaded) => ({
                ...loaded,
                runners: loaded.runners.some((r) => r.id === updated.id)
                  ? loaded.runners.map((r) => (r.id === updated.id ? updated : r))
                  : withNewRunner(loaded.runners, updated),
              }));
            }
          });
        onCleanup(() => {
          live.unsubscribe();
          release();
        });
        this.poller?.unsubscribe();
        this.poller = timer(REFRESH_MS, REFRESH_MS)
          .pipe(
            startWith(0),
            switchMap(() =>
              forkJoin([this.api.listHosts(workspaceId), this.api.listRunners(workspaceId, projectId)]).pipe(
                catchError((error: unknown) => {
                  this.actionError.set(apiErrorMessage(error, t("host.runner.loadFailed")));
                  return of(undefined);
                }),
              ),
            ),
            takeUntilDestroyed(this.destroyRef),
          )
          .subscribe((result) => {
            if (result !== undefined) {
              this.data.set({ hosts: result[0].hosts, runners: result[1].runners });
              this.keepSelectionValid();
            }
          });
      });
    });
  }

  protected startable(): Host[] {
    return startableHosts(this.data()?.hosts ?? [], this.authState.user()?.id);
  }

  protected isOwn(runner: Runner): boolean {
    return runner.ownerId === this.authState.user()?.id;
  }

  /** Owners and admins may also stop other members' runners. */
  protected canManage(): boolean {
    const role = this.workspaceState.workspaces().find((workspace) => workspace.id === this.workspaceId())?.role;
    return role === "owner" || role === "admin";
  }

  protected isActive(runner: Runner): boolean {
    return isActiveRunner(runner);
  }

  protected stateLabel(runner: Runner): string {
    return RUNNER_STATE_LABELS[runner.state];
  }

  protected stateVariant(runner: Runner): PillVariant {
    switch (runner.state) {
      case "running":
        return "success";
      case "starting":
        return "warning";
      case "failed":
        return "danger";
      case "stopped":
        return "neutral";
    }
  }

  protected policyLabel(policy: RunnerPolicy): string {
    return POLICY_LABELS[policy];
  }

  protected start(event: Event): void {
    event.preventDefault();
    const hostId = this.selectedHostId();
    if (hostId === "" || this.starting()) {
      return;
    }
    this.starting.set(true);
    this.actionError.set(null);
    this.api
      .startRunner(this.workspaceId(), this.projectId(), hostId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (runner) => {
          this.starting.set(false);
          this.refresh((loaded) => ({ ...loaded, runners: withNewRunner(loaded.runners, runner) }));
        },
        error: (error: unknown) => {
          this.starting.set(false);
          this.actionError.set(apiErrorMessage(error, t("host.runner.startFailed")));
        },
      });
  }

  protected changePolicy(runner: Runner, value: string): void {
    const policy = RunnerPolicy.safeParse(value);
    if (!policy.success || policy.data === runner.policy) {
      return;
    }
    this.actionError.set(null);
    this.api
      .updateRunnerPolicy(this.workspaceId(), this.projectId(), runner.id, policy.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.refresh((loaded) => ({ ...loaded, runners: loaded.runners.map((r) => (r.id === updated.id ? updated : r)) }));
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, t("host.runner.policyFailed")));
        },
      });
  }

  protected stop(runner: Runner): void {
    this.actionError.set(null);
    this.api
      .stopRunner(this.workspaceId(), this.projectId(), runner.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.refresh((loaded) => ({ ...loaded, runners: loaded.runners.map((r) => (r.id === updated.id ? updated : r)) }));
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, t("host.runner.stopFailed")));
        },
      });
  }

  private refresh(update: (loaded: Loaded) => Loaded): void {
    const current = this.data();
    if (current !== null) {
      this.data.set(update(current));
      this.keepSelectionValid();
    }
  }

  /** The selection always points to a startable host (or is empty). */
  private keepSelectionValid(): void {
    const options = this.startable();
    if (!options.some((host) => host.id === this.selectedHostId())) {
      this.selectedHostId.set(options[0]?.id ?? "");
    }
  }
}
