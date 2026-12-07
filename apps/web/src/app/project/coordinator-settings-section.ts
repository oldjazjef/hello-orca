import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { type CoordinatorSettings, type UpdateCoordinatorSettingsRequest, UpdateCoordinatorSettingsRequest as UpdateSettingsSchema } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";

/**
 * Koordinator-Einstellungen eines Projekts (FR-KOOR-01/03): Freigabepflicht für Pläne und der Prompt des Koordinators.
 * Nur Owner und Admins bearbeiten; Mitglieder sehen den Stand.
 */
@Component({
  selector: "orca-coordinator-settings",
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="coordinator-settings" aria-labelledby="coordinator-settings-heading" data-testid="coordinator-settings">
      <h2 id="coordinator-settings-heading">Koordinator</h2>
      @if (loadError(); as message) {
        <p class="field-error" role="alert" data-testid="coordinator-settings-error">{{ message }}</p>
      }
      @if (settings(); as current) {
        <p class="hint">Der Koordinator ist &#64;{{ current.handle }}. Ein Auftrag an ihn erzeugt einen Plan, den Menschen freigeben.</p>
        @if (canEdit()) {
          <form class="form" [formGroup]="form" (ngSubmit)="save()" novalidate data-testid="coordinator-form">
            <label class="checkbox">
              <input type="checkbox" formControlName="planApprovalRequired" data-testid="plan-approval-input" />
              Pläne vor der Ausführung freigeben (Standard)
            </label>
            <label for="coordinator-prompt">Prompt des Koordinators</label>
            <textarea id="coordinator-prompt" formControlName="prompt" rows="6" data-testid="coordinator-prompt-input"></textarea>
            <p class="hint">Die Teams und Agents des Projekts werden automatisch ergänzt.</p>
            @if (formError(); as message) {
              <p class="field-error" role="alert" data-testid="coordinator-form-error">{{ message }}</p>
            }
            <button type="submit" [disabled]="saving()">Speichern</button>
          </form>
        } @else {
          <dl class="facts" data-testid="coordinator-readonly">
            <dt>Freigabe</dt>
            <dd>{{ current.planApprovalRequired ? "erforderlich" : "nicht nötig" }}</dd>
          </dl>
        }
      }
    </section>
  `,
  styles: `
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 0.25rem 0.75rem;
    }
    .facts dd {
      margin: 0;
    }
    .checkbox {
      display: flex;
      gap: 0.5rem;
      align-items: center;
    }
    .hint {
      color: var(--muted-foreground);
    }
  `,
})
export class CoordinatorSettingsSection implements OnInit {
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly settings = signal<CoordinatorSettings | undefined>(undefined);
  protected readonly canEdit = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly formError = signal<string | null>(null);
  protected readonly saving = signal(false);

  protected readonly form = this.fb.group({
    planApprovalRequired: true,
    prompt: "",
  });

  ngOnInit(): void {
    this.api
      .getCoordinatorSettings(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.settings.set(settings);
          this.form.reset({ planApprovalRequired: settings.planApprovalRequired, prompt: settings.prompt });
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, "Die Koordinator-Einstellungen konnten nicht geladen werden."));
        },
      });
    this.api
      .getWorkspace(this.workspaceId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (workspace) => {
          this.canEdit.set(workspace.role === "owner" || workspace.role === "admin");
        },
        error: () => {
          this.canEdit.set(false);
        },
      });
  }

  /** Speichert Freigabepflicht und Prompt; der Server prüft die Rolle erneut. */
  protected save(): void {
    this.formError.set(null);
    const parsed = UpdateSettingsSchema.safeParse(this.payload());
    if (!parsed.success) {
      this.formError.set(parsed.error.issues[0]?.message ?? "Ungültige Eingabe.");
      return;
    }
    this.saving.set(true);
    this.api
      .updateCoordinatorSettings(this.workspaceId(), this.projectId(), parsed.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.saving.set(false);
          this.settings.set(settings);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.formError.set(apiErrorMessage(error, "Die Koordinator-Einstellungen konnten nicht gespeichert werden."));
        },
      });
  }

  private payload(): UpdateCoordinatorSettingsRequest {
    const value = this.form.getRawValue();
    return { planApprovalRequired: value.planApprovalRequired, prompt: value.prompt };
  }
}
