import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, linkedSignal, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";

/**
 * Remote work per project: whether the mobile app may change anything (messages, jobs, approvals, answers). The
 * server enforces it for app sessions; off means the app shows the project read-only. Owners and admins only.
 */
@Component({
  selector: "orca-remote-work",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack" aria-labelledby="remote-work-heading" data-testid="remote-work">
      <div>
        <h2 id="remote-work-heading">{{ t("project.remoteWork.heading") }}</h2>
        <p class="hint">{{ t("project.remoteWork.description") }}</p>
      </div>
      <div class="card stack">
        <label class="checkbox">
          <input
            type="checkbox"
            [checked]="allowed()"
            [disabled]="saving()"
            (change)="toggle($event)"
            data-testid="remote-work-input"
          />
          <span>{{ t("project.remoteWork.label") }}</span>
        </label>
        <p class="hint" data-testid="remote-work-state">
          {{ allowed() ? t("project.remoteWork.onHint") : t("project.remoteWork.offHint") }}
        </p>
        <p class="hint">{{ t("project.remoteWork.webHint") }}</p>
        @if (error(); as message) {
          <p class="field-error" role="alert" data-testid="remote-work-error">{{ message }}</p>
        }
        @if (saved()) {
          <p class="hint" role="status" data-testid="remote-work-saved">{{ t("project.remoteWork.saved") }}</p>
        }
      </div>
    </section>
  `,
})
export class RemoteWorkSection {
  protected readonly t = t;
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  /** Value from the loaded project. */
  readonly initial = input.required<boolean>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly allowed = linkedSignal(() => this.initial());
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);
  protected readonly error = signal<string | null>(null);

  protected toggle(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    const wanted = target.checked;
    this.error.set(null);
    this.saved.set(false);
    this.saving.set(true);
    this.api
      .setRemoteWork(this.workspaceId(), this.projectId(), { allowed: wanted })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (project) => {
          this.saving.set(false);
          this.allowed.set(project.remoteWorkAllowed);
          this.saved.set(true);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          target.checked = this.allowed();
          this.error.set(apiErrorMessage(error, t("project.remoteWork.failed")));
        },
      });
  }
}
