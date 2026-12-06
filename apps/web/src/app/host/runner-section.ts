import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FormsModule } from "@angular/forms";
import { type Host, type Runner, RunnerPolicy } from "@orca/protocol";
import { catchError, filter, forkJoin, of, startWith, Subscription, switchMap, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { ProjectStream } from "../realtime/project-stream";
import { ALL_POLICIES, isActiveRunner, POLICY_LABELS, RUNNER_STATE_LABELS, startableHosts } from "./host-labels";

interface Loaded {
  readonly hosts: readonly Host[];
  readonly runners: readonly Runner[];
}

const REFRESH_MS = 5000;

/** Runner eines Projekts (FR-RUN-01/05): für alle sichtbar mit Policy, starten/ändern/stoppen nur auf eigenen Hosts und Runnern. */
@Component({
  selector: "orca-runner-section",
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Runner</h2>
    @if (actionError(); as message) {
      <p class="field-error" role="alert" data-testid="runner-error">{{ message }}</p>
    }
    @let current = data();
    @if (current === null) {
      <p role="status">Runner werden geladen …</p>
    } @else {
      @if (current.runners.length === 0) {
        <p>Für dieses Projekt läuft noch kein Runner.</p>
      } @else {
        <table class="table" data-testid="runner-list">
          <thead>
            <tr><th>Host</th><th>Besitzer</th><th>Zustand</th><th>Wer darf ihn nutzen?</th><th></th></tr>
          </thead>
          <tbody>
            @for (runner of current.runners; track runner.id) {
              <tr>
                <td>{{ runner.hostName }}</td>
                <td>{{ runner.ownerName }}</td>
                <td>
                  {{ stateLabel(runner) }}
                  @if (runner.error !== null) {
                    <small class="hint"> – {{ runner.error }}</small>
                  }
                </td>
                <td>
                  @if (isOwn(runner)) {
                    <select #policy [attr.aria-label]="'Policy des Runners auf ' + runner.hostName" (change)="changePolicy(runner, policy.value)">
                      @for (option of policies; track option) {
                        <option [value]="option" [selected]="option === runner.policy">{{ policyLabel(option) }}</option>
                      }
                    </select>
                  } @else {
                    {{ policyLabel(runner.policy) }}
                  }
                </td>
                <td>
                  @if (isOwn(runner) && isActive(runner)) {
                    <button type="button" (click)="stop(runner)">Stoppen</button>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      }

      <h3>Runner hochfahren</h3>
      @if (startable().length === 0) {
        <p class="hint" data-testid="no-host">
          Sie haben keinen verfügbaren Host: Er muss Ihnen gehören, online und nicht ausgelastet sein. Hosts verbinden Sie unter «Hosts» im Workspace.
        </p>
      } @else {
        <form class="form" (submit)="start($event)">
          <label for="runner-host">Host</label>
          <select id="runner-host" [ngModel]="selectedHostId()" (ngModelChange)="selectedHostId.set($event)" name="host">
            @for (host of startable(); track host.id) {
              <option [value]="host.id">{{ host.name }} ({{ host.activeRunners }} / {{ host.maxRunners }})</option>
            }
          </select>
          <button type="submit" [disabled]="starting()">Runner hochfahren</button>
        </form>
      }
    }
  `,
})
export class RunnerSection {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly authState = inject(AuthState);
  private readonly stream = inject(ProjectStream);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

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
        // Runner-Änderungen kommen live über den Stream; die Hosts (ohne Ereignis) werden weiter abgefragt.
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
                  : [updated, ...loaded.runners],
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
                  this.actionError.set(apiErrorMessage(error, "Die Runner konnten nicht geladen werden."));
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

  protected isActive(runner: Runner): boolean {
    return isActiveRunner(runner);
  }

  protected stateLabel(runner: Runner): string {
    return RUNNER_STATE_LABELS[runner.state];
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
          this.refresh((loaded) => ({ ...loaded, runners: [runner, ...loaded.runners] }));
        },
        error: (error: unknown) => {
          this.starting.set(false);
          this.actionError.set(apiErrorMessage(error, "Der Runner konnte nicht gestartet werden."));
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
          this.actionError.set(apiErrorMessage(error, "Die Policy konnte nicht geändert werden."));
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
          this.actionError.set(apiErrorMessage(error, "Der Runner konnte nicht gestoppt werden."));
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

  /** Die Auswahl zeigt immer auf einen startbaren Host (oder ist leer). */
  private keepSelectionValid(): void {
    const options = this.startable();
    if (!options.some((host) => host.id === this.selectedHostId())) {
      this.selectedHostId.set(options[0]?.id ?? "");
    }
  }
}
