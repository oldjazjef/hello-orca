import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { type CoordinatorSettings, modelSuggestionsFor, UpdateCoordinatorSettingsRequest as UpdateSettingsSchema } from "@orca/protocol";
import type { z } from "zod";
import { FormField } from "../ui/form-field";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";

/**
 * Koordinator-Einstellungen eines Projekts (FR-KOOR-01/03): Freigabepflicht für Pläne, parallele Jobs und der Prompt des Koordinators.
 * Nur Owner und Admins bearbeiten; Mitglieder sehen den Stand.
 */
@Component({
  selector: "orca-coordinator-settings",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FormField],
  template: `
    <section class="stack" aria-labelledby="coordinator-settings-heading" data-testid="coordinator-settings">
      <div>
        <h2 id="coordinator-settings-heading">Koordinator</h2>
        @if (settings(); as current) {
          <p class="hint">Der Koordinator ist &#64;{{ current.handle }}. Ein Auftrag an ihn erzeugt einen Plan, den Menschen freigeben.</p>
        }
      </div>
      @if (loadError(); as message) {
        <p class="field-error" role="alert" data-testid="coordinator-settings-error">{{ message }}</p>
      }
      @if (settings(); as current) {
        @if (canEdit()) {
          <form class="card form" [formGroup]="form" (ngSubmit)="save()" novalidate data-testid="coordinator-form">
            <label class="checkbox">
              <input type="checkbox" formControlName="planApprovalRequired" data-testid="plan-approval-input" />
              Pläne vor der Ausführung freigeben (Standard)
            </label>
            <orca-form-field label="Parallele Jobs" inputId="coordinator-max-parallel" hint="So viele Jobs laufen in diesem Projekt gleichzeitig pro Runner.">
              <input id="coordinator-max-parallel" type="number" min="1" max="8" step="1" formControlName="maxParallelJobs" data-testid="max-parallel-input" />
            </orca-form-field>
            <orca-form-field
              label="Modell (optional)"
              inputId="coordinator-model"
              hint="Leer lassen für den Standard der CLI. Jeder Modellname der CLI geht, z. B. opus oder claude-opus-5-5."
            >
              <input id="coordinator-model" formControlName="model" autocomplete="off" placeholder="Standard der CLI" list="coordinator-models" data-testid="coordinator-model-input" />
              <datalist id="coordinator-models">
                @for (model of suggestions(current.capability); track model) {
                  <option [value]="model"></option>
                }
              </datalist>
            </orca-form-field>
            <orca-form-field label="Prompt des Koordinators" inputId="coordinator-prompt" hint="Die Teams und Agents des Projekts werden automatisch ergänzt.">
              <textarea id="coordinator-prompt" formControlName="prompt" rows="6" data-testid="coordinator-prompt-input"></textarea>
            </orca-form-field>
            @if (formError(); as message) {
              <p class="field-error" role="alert" data-testid="coordinator-form-error">{{ message }}</p>
            }
            <div class="save-bar">
              <button type="submit" class="btn btn-primary" [disabled]="saving()">Speichern</button>
            </div>
          </form>
        } @else {
          <dl class="card facts" data-testid="coordinator-readonly">
            <dt>Freigabe</dt>
            <dd>{{ current.planApprovalRequired ? "erforderlich" : "nicht nötig" }}</dd>
            <dt>Parallele Jobs</dt>
            <dd data-testid="max-parallel-readonly">{{ current.maxParallelJobs }}</dd>
            <dt>Modell</dt>
            <dd data-testid="coordinator-model-readonly">{{ current.model ?? "Standard der CLI" }}</dd>
          </dl>
        }
      }
    </section>
  `,
  styles: `
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: calc(var(--spacing) * 2) calc(var(--spacing) * 4);
      margin: 0;
    }
    .facts dt {
      color: var(--muted-foreground);
    }
    .facts dd {
      margin: 0;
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
    maxParallelJobs: 3,
    prompt: "",
    model: "",
  });

  ngOnInit(): void {
    this.api
      .getCoordinatorSettings(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.settings.set(settings);
          this.form.reset({ planApprovalRequired: settings.planApprovalRequired, maxParallelJobs: settings.maxParallelJobs, prompt: settings.prompt, model: settings.model ?? "" });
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

  /** Speichert Freigabepflicht, Parallelität und Prompt; der Server prüft die Rolle erneut. */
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

  protected suggestions(capability: string): readonly string[] {
    return modelSuggestionsFor(capability);
  }

  private payload(): z.input<typeof UpdateSettingsSchema> {
    const value = this.form.getRawValue();
    return { planApprovalRequired: value.planApprovalRequired, maxParallelJobs: value.maxParallelJobs, prompt: value.prompt, model: value.model };
  }
}
