import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { AgentEffort, type CoordinatorSettings, type ModelProvider, modelSuggestionsFor, PROVIDER_MODEL_SUGGESTIONS, providerCli, UpdateCoordinatorSettingsRequest as UpdateSettingsSchema } from "@orca/protocol";
import { ModelProvidersStore } from "../providers/model-providers-store";
import type { z } from "zod";
import { MentionField } from "../chat/mention-field";
import { t } from "../i18n/i18n";
import { FormField } from "../ui/form-field";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";

/**
 * Coordinator settings of a project (FR-KOOR-01/03): approval requirement for plans, parallel jobs and the coordinator prompt.
 * Only owners and admins can edit; members see the current state.
 */
@Component({
  selector: "orca-coordinator-settings",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FormField, MentionField],
  template: `
    <section class="stack" aria-labelledby="coordinator-settings-heading" data-testid="coordinator-settings">
      <div>
        <h2 id="coordinator-settings-heading">{{ t("project.coordinator.heading") }}</h2>
        @if (settings(); as current) {
          <p class="hint">{{ t("project.coordinator.description", { handle: current.handle }) }}</p>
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
              {{ t("project.coordinator.planApproval") }}
            </label>
            <orca-form-field [label]="t('project.coordinator.parallelJobs')" inputId="coordinator-max-parallel" [hint]="t('project.coordinator.parallelJobsHint')">
              <input id="coordinator-max-parallel" type="number" min="1" max="8" step="1" formControlName="maxParallelJobs" data-testid="max-parallel-input" />
            </orca-form-field>
            <orca-form-field [label]="t('providers.agent.label')" inputId="coordinator-provider" [hint]="providerHint(form.controls.providerId.value)">
              <select id="coordinator-provider" formControlName="providerId" data-testid="coordinator-provider-input">
                <option value="">{{ t("providers.agent.login") }}</option>
                @for (provider of providerChoices(current.capability, form.controls.providerId.value); track provider.id) {
                  <option [value]="provider.id">{{ provider.name }} · {{ kindLabel(provider) }}</option>
                }
              </select>
            </orca-form-field>
            <orca-form-field
              [label]="t('project.coordinator.model')"
              inputId="coordinator-model"
              [hint]="t('project.coordinator.modelHint')"
            >
              <input id="coordinator-model" formControlName="model" autocomplete="off" [attr.placeholder]="t('project.coordinator.modelPlaceholder')" list="coordinator-models" data-testid="coordinator-model-input" />
              <datalist id="coordinator-models">
                @for (model of suggestions(current.capability, form.controls.providerId.value); track model) {
                  <option [value]="model"></option>
                }
              </datalist>
            </orca-form-field>
            <orca-form-field [label]="t('project.coordinator.effort')" inputId="coordinator-effort" [hint]="t('project.coordinator.effortHint')">
              <select id="coordinator-effort" formControlName="effort" data-testid="coordinator-effort-input">
                <option value="">{{ t("project.coordinator.modelPlaceholder") }}</option>
                @for (level of efforts; track level) {
                  <option [value]="level">{{ level }}</option>
                }
              </select>
            </orca-form-field>
            <orca-form-field [label]="t('project.coordinator.prompt')" inputId="coordinator-prompt" [hint]="t('project.coordinator.promptHint')">
              <textarea id="coordinator-prompt" formControlName="prompt" rows="6" [orcaMentions]="{ workspaceId: workspaceId(), projectId: projectId() }" data-testid="coordinator-prompt-input"></textarea>
            </orca-form-field>
            @if (formError(); as message) {
              <p class="field-error" role="alert" data-testid="coordinator-form-error">{{ message }}</p>
            }
            <div class="save-bar">
              <button type="submit" class="btn btn-primary" [disabled]="saving()">{{ t("project.coordinator.save") }}</button>
            </div>
          </form>
        } @else {
          <dl class="card facts" data-testid="coordinator-readonly">
            <dt>{{ t("project.coordinator.approval") }}</dt>
            <dd>{{ current.planApprovalRequired ? t("project.coordinator.approvalRequired") : t("project.coordinator.approvalNotNeeded") }}</dd>
            <dt>{{ t("project.coordinator.parallelJobs") }}</dt>
            <dd data-testid="max-parallel-readonly">{{ current.maxParallelJobs }}</dd>
            <dt>{{ t("project.coordinator.modelShort") }}</dt>
            <dd data-testid="coordinator-model-readonly">{{ current.model ?? t("project.coordinator.modelPlaceholder") }}</dd>
            <dt>{{ t("project.coordinator.effortShort") }}</dt>
            <dd data-testid="coordinator-effort-readonly">{{ current.effort ?? t("project.coordinator.modelPlaceholder") }}</dd>
            <dt>{{ t("providers.agent.label") }}</dt>
            <dd data-testid="coordinator-provider-readonly">{{ providerName(current.providerId) }}</dd>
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
  protected readonly t = t;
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
    effort: "",
    providerId: "",
  });

  protected readonly efforts = AgentEffort.options;
  private readonly store = inject(ModelProvidersStore);
  protected readonly providers = computed<readonly ModelProvider[]>(() => this.store.providers(this.workspaceId())());

  ngOnInit(): void {
    this.api
      .getCoordinatorSettings(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.settings.set(settings);
          this.form.reset({ planApprovalRequired: settings.planApprovalRequired, maxParallelJobs: settings.maxParallelJobs, prompt: settings.prompt, model: settings.model ?? "", effort: settings.effort ?? "", providerId: settings.providerId ?? "" });
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("project.coordinator.loadFailed")));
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

  /** Saves approval requirement, parallelism and prompt; the server checks the role again. */
  protected save(): void {
    this.formError.set(null);
    const parsed = UpdateSettingsSchema.safeParse(this.payload());
    if (!parsed.success) {
      this.formError.set(this.issueMessage(parsed.error.issues[0]));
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
          this.formError.set(apiErrorMessage(error, t("project.coordinator.saveFailed")));
        },
      });
  }

  /** Maps a schema issue to a message in the active language. */
  private issueMessage(issue: z.core.$ZodIssue | undefined): string {
    switch (issue?.path[0]) {
      case "maxParallelJobs":
        if (issue.code === "too_small") {
          return t("project.coordinator.errors.atLeast");
        }
        return issue.code === "too_big" ? t("project.coordinator.errors.atMost") : t("project.coordinator.errors.wholeNumber");
      case "prompt":
        return t("project.coordinator.errors.promptTooLong");
      case "model":
        return t("project.coordinator.errors.invalidModel");
      default:
        return t("project.coordinator.errors.invalid");
    }
  }

  protected suggestions(capability: string, providerId: string): readonly string[] {
    const provider = this.providerById(providerId);
    return provider === undefined ? modelSuggestionsFor(capability) : PROVIDER_MODEL_SUGGESTIONS[provider.kind];
  }

  /** Providers for the coordinator's CLI (and the chosen one, so that the select shows it). */
  protected providerChoices(capability: string, providerId: string): readonly ModelProvider[] {
    return this.providers().filter((provider) => provider.id === providerId || providerCli(provider.kind) === capability);
  }

  protected kindLabel(provider: ModelProvider): string {
    return t(`providers.kinds.${provider.kind}`);
  }

  protected providerHint(providerId: string): string {
    const provider = this.providerById(providerId);
    return provider === undefined
      ? t("providers.agent.hintLogin")
      : t("providers.agent.hintProvider", { name: provider.name, kind: this.kindLabel(provider), cli: providerCli(provider.kind) });
  }

  protected providerName(providerId: string | null): string {
    return this.providerById(providerId ?? "")?.name ?? t("providers.agent.login");
  }

  private providerById(providerId: string): ModelProvider | undefined {
    return providerId === "" ? undefined : this.providers().find((provider) => provider.id === providerId);
  }

  private payload(): z.input<typeof UpdateSettingsSchema> {
    const value = this.form.getRawValue();
    return { planApprovalRequired: value.planApprovalRequired, maxParallelJobs: value.maxParallelJobs, prompt: value.prompt, model: value.model, effort: value.effort === "" ? null : AgentEffort.parse(value.effort), providerId: value.providerId === "" ? null : value.providerId };
  }
}
