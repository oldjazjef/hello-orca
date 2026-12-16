import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { Router } from "@angular/router";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { WorkspaceState } from "../workspace/workspace-state";

/**
 * Delete a project permanently (owners and admins only). Clearly set apart as a danger zone; the dialog says what is
 * lost and asks for the project name. GitHub repositories, branches and pull requests stay untouched.
 */
@Component({
  selector: "orca-delete-project",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, FormField],
  template: `
    <section class="stack" aria-labelledby="delete-project-heading" data-testid="delete-project">
      <div>
        <h2 id="delete-project-heading">{{ t("project.delete.heading") }}</h2>
        <p class="hint">{{ t("project.delete.summary", { name: projectName() }) }}</p>
      </div>
      <div class="card danger">
        <div class="danger-text">
          <strong>{{ t("project.delete.dangerZone") }}</strong>
          <p>{{ t("project.delete.dangerText") }}</p>
          <p class="hint">{{ t("project.delete.githubHint") }}</p>
        </div>
        <button type="button" class="btn btn-destructive" data-testid="delete-project-open" (click)="openDialog()">{{ t("project.delete.open") }}</button>
      </div>
    </section>

    @if (open()) {
      <orca-dialog [heading]="t('project.delete.dialogHeading')" (closed)="closeDialog()">
        <form class="stack" (submit)="confirm($event)" novalidate data-testid="delete-project-form">
          <p>
            {{ t("project.delete.dialogText", { name: projectName() }) }} <strong>{{ t("project.delete.irreversible") }}</strong>
            {{ t("project.delete.dialogGithub") }}
          </p>
          <orca-form-field [label]="t('project.delete.confirmLabel')" inputId="delete-project-name" [hint]="projectName()">
            <input
              id="delete-project-name"
              autocomplete="off"
              spellcheck="false"
              [value]="typed()"
              (input)="onInput($event)"
              data-testid="delete-project-name"
            />
          </orca-form-field>
          @if (error(); as message) {
            <p class="field-error" role="alert" data-testid="delete-project-error">{{ message }}</p>
          }
          <div class="actions">
            <button type="button" class="btn btn-ghost" (click)="closeDialog()">{{ t("project.delete.cancel") }}</button>
            <button type="submit" class="btn btn-danger-solid" [disabled]="!matches() || deleting()" data-testid="delete-project-confirm">
              {{ deleting() ? t("project.delete.deleting") : t("project.delete.confirm") }}
            </button>
          </div>
        </form>
      </orca-dialog>
    }
  `,
  styles: `
    .danger {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: calc(var(--spacing) * 4);
      border-color: var(--destructive);
    }
    .danger-text {
      flex: 1 1 20rem;
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .danger-text strong {
      color: var(--destructive);
    }
    .danger-text p {
      margin: 0;
    }
    form p {
      margin: 0;
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: calc(var(--spacing) * 2);
    }
    .btn-danger-solid {
      background: var(--destructive);
      border-color: var(--destructive);
      color: var(--destructive-foreground);
    }
    .btn-danger-solid:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
  `,
})
export class DeleteProjectSection {
  protected readonly t = t;
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly projectName = input.required<string>();

  private readonly api = inject(ApiClient);
  private readonly router = inject(Router);
  private readonly workspaceState = inject(WorkspaceState);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly open = signal(false);
  protected readonly typed = signal("");
  protected readonly deleting = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly matches = computed(() => this.typed().trim() === this.projectName().trim());

  protected openDialog(): void {
    this.typed.set("");
    this.error.set(null);
    this.open.set(true);
  }

  protected closeDialog(): void {
    if (!this.deleting()) {
      this.open.set(false);
    }
  }

  protected onInput(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.typed.set(event.target.value);
    }
  }

  protected confirm(event: Event): void {
    event.preventDefault();
    if (!this.matches() || this.deleting()) {
      return;
    }
    this.deleting.set(true);
    this.error.set(null);
    const workspaceId = this.workspaceId();
    const projectId = this.projectId();
    this.api
      .deleteProject(workspaceId, projectId, { confirmName: this.typed() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.workspaceState.removeProject(workspaceId, projectId);
          void this.router.navigate(["/w", workspaceId]);
        },
        error: (error: unknown) => {
          this.deleting.set(false);
          this.error.set(apiErrorMessage(error, t("project.delete.failed")));
        },
      });
  }
}
