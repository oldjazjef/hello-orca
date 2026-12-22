import { ChangeDetectionStrategy, Component, computed, inject, input } from "@angular/core";
import { AgentEffort, type ModelProvider, modelSuggestionsFor, PROVIDER_MODEL_SUGGESTIONS, providerCli } from "@orca/protocol";
import { type AbstractControl, type FormArray, ReactiveFormsModule } from "@angular/forms";
import { visibleError } from "../auth/zod-validator";
import { MentionField, type MentionScope } from "../chat/mention-field";
import { t } from "../i18n/i18n";
import { ModelProvidersStore } from "../providers/model-providers-store";
import { FormField } from "../ui/form-field";
import { type AgentGroup, firstInvalidAlias, firstInvalidCommand, newAgentGroup, permissionHelp, permissionModeOptions } from "./team-form";

/**
 * Editor for a team's agents (FR-TEAM-02): name, handle, role, capability and allowed repositories.
 * Used for workspace templates and project teams. Validation uses the schemas from `@orca/protocol`.
 */
@Component({
  selector: "orca-agents-editor",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FormField, MentionField],
  template: `
    <div class="agents" data-testid="agents-editor">
      <h3>{{ t("teams.agents.heading") }}</h3>
      @for (agent of agents().controls; track $index; let index = $index) {
        <fieldset class="agent" [formGroup]="agent" [attr.data-testid]="'agent-' + index">
          <legend>{{ t("teams.agents.agentN", { n: index + 1 }) }}</legend>
          <button type="button" class="btn btn-sm remove" (click)="remove(index)" [attr.aria-label]="t('teams.agents.removeAria', { n: index + 1 })">{{ t("teams.agents.remove") }}</button>
          <div class="row">
            <orca-form-field [label]="t('teams.agents.name')" [inputId]="'agent-' + index + '-name'" [error]="error(agent.controls.name)">
              <input [id]="'agent-' + index + '-name'" formControlName="name" autocomplete="off" />
            </orca-form-field>
            <orca-form-field [label]="t('teams.agents.handle')" [inputId]="'agent-' + index + '-handle'" [hint]="t('teams.agents.handleHint')" [error]="error(agent.controls.handle)">
              <input [id]="'agent-' + index + '-handle'" formControlName="handle" autocomplete="off" />
            </orca-form-field>
          </div>
          <div class="row">
            <orca-form-field [label]="t('teams.agents.capability')" [inputId]="'agent-' + index + '-capability'" [hint]="t('teams.agents.capabilityHint')" [error]="error(agent.controls.capability)">
              <input [id]="'agent-' + index + '-capability'" formControlName="capability" autocomplete="off" />
            </orca-form-field>
            <orca-form-field [label]="t('teams.agents.repositories')" [inputId]="'agent-' + index + '-repos'" [hint]="t('teams.agents.repositoriesHint')" [error]="aliasError(agent)">
              <input [id]="'agent-' + index + '-repos'" formControlName="repositoryAliases" autocomplete="off" />
            </orca-form-field>
          </div>
          <div class="row">
            <orca-form-field [label]="t('providers.agent.label')" [inputId]="'agent-' + index + '-provider'" [hint]="providerHint(agent.controls.providerId.value)">
              <select [id]="'agent-' + index + '-provider'" formControlName="providerId" (change)="providerChanged(agent)" data-testid="agent-provider">
                <option value="">{{ t("providers.agent.login") }}</option>
                @for (provider of providerChoices(agent.controls.capability.value, agent.controls.providerId.value); track provider.id) {
                  <option [value]="provider.id">{{ provider.name }} · {{ kindLabel(provider) }}</option>
                }
              </select>
            </orca-form-field>
            <orca-form-field
              [label]="t('teams.agents.model')"
              [inputId]="'agent-' + index + '-model'"
              [hint]="agent.controls.providerId.value === '' ? t('teams.agents.modelHint') : t('providers.agent.modelHintProvider')"
              [error]="error(agent.controls.model)"
            >
              <input [id]="'agent-' + index + '-model'" formControlName="model" autocomplete="off" [attr.placeholder]="t('teams.agents.modelPlaceholder')" [attr.list]="'agent-' + index + '-models'" />
              <datalist [id]="'agent-' + index + '-models'">
                @for (model of suggestions(agent.controls.capability.value, agent.controls.providerId.value); track model) {
                  <option [value]="model"></option>
                }
              </datalist>
            </orca-form-field>
          </div>
          <orca-form-field [label]="t('teams.agents.effort')" [inputId]="'agent-' + index + '-effort'" [hint]="t('teams.agents.effortHint')">
            <select [id]="'agent-' + index + '-effort'" formControlName="effort" data-testid="agent-effort">
              <option value="">{{ t("teams.agents.modelPlaceholder") }}</option>
              @for (level of efforts; track level) {
                <option [value]="level">{{ level }}</option>
              }
            </select>
          </orca-form-field>
          <orca-form-field [label]="t('teams.agents.role')" [inputId]="'agent-' + index + '-role'" [error]="error(agent.controls.rolePrompt)">
            <textarea [id]="'agent-' + index + '-role'" formControlName="rolePrompt" rows="3" [orcaMentions]="scope()"></textarea>
          </orca-form-field>
          <orca-form-field [label]="t('teams.agents.permission')" [inputId]="'agent-' + index + '-mode'" [hint]="help(agent.controls.permissionMode.value)">
            <select [id]="'agent-' + index + '-mode'" formControlName="permissionMode">
              @for (option of permissionOptions(); track option.value) {
                <option [value]="option.value">{{ option.label }}</option>
              }
            </select>
          </orca-form-field>
          @if (agent.controls.permissionMode.value === "edit_and_run") {
            <orca-form-field [label]="t('teams.agents.commands')" [inputId]="'agent-' + index + '-commands'" [hint]="t('teams.agents.commandsHint')" [error]="commandError(agent)">
              <textarea [id]="'agent-' + index + '-commands'" formControlName="allowedCommands" rows="3"></textarea>
            </orca-form-field>
          }
        </fieldset>
      } @empty {
        <p class="hint">{{ t("teams.agents.none") }}</p>
      }
      <button type="button" class="btn btn-sm add" (click)="add()">{{ t("teams.agents.add") }}</button>
    </div>
  `,
  styles: `
    .agents {
      display: grid;
      gap: var(--stack-gap);
    }
    .agent {
      position: relative;
      display: grid;
      gap: var(--stack-gap);
      margin: 0;
      padding: var(--card-padding);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--muted);
    }
    legend {
      padding-inline: calc(var(--spacing) * 2);
      font-weight: 600;
      font-size: var(--text-sm);
    }
    .remove {
      position: absolute;
      inset-block-start: calc(var(--spacing) * -4);
      inset-inline-end: calc(var(--spacing) * 3);
    }
    .row {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--stack-gap);
      align-items: start;
    }
    .add {
      justify-self: start;
    }
    @media (max-width: 40rem) {
      .row {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `,
})
export class AgentsEditor {
  protected readonly t = t;
  readonly agents = input.required<FormArray<AgentGroup>>();
  /** Workspace whose model providers can be chosen; without it only the host login is offered. */
  readonly workspaceId = input<string | null>(null);
  /** Project whose references, boards and files the prompts can point to with `@`; `null` for a template. */
  readonly projectId = input<string | null>(null);
  protected readonly scope = computed<MentionScope | null>(() => {
    const workspaceId = this.workspaceId();
    const projectId = this.projectId();
    return workspaceId === null || projectId === null ? null : { workspaceId, projectId };
  });

  private readonly store = inject(ModelProvidersStore);
  protected readonly providers = computed<readonly ModelProvider[]>(() => {
    const workspaceId = this.workspaceId();
    return workspaceId === null ? [] : this.store.providers(workspaceId)();
  });

  protected readonly permissionOptions = permissionModeOptions;
  protected readonly efforts = AgentEffort.options;

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
  }

  /** Model suggestions for the chosen provider or else the entered capability (e.g. Claude aliases or the Codex CLI models). */
  protected suggestions(capability: string, providerId: string): readonly string[] {
    const provider = this.providerById(providerId);
    return provider === undefined ? modelSuggestionsFor(capability.trim()) : PROVIDER_MODEL_SUGGESTIONS[provider.kind];
  }

  /**
   * Providers that fit the agent's CLI (claude or codex); any provider if the capability is neither, and always the
   * chosen one so that the select shows it. Choosing one sets the capability (`providerChanged`).
   */
  protected providerChoices(capability: string, providerId: string): readonly ModelProvider[] {
    const cli = capability.trim();
    return this.providers().filter((provider) => provider.id === providerId || (cli !== "claude" && cli !== "codex") || providerCli(provider.kind) === cli);
  }

  protected kindLabel(provider: ModelProvider): string {
    return t(`providers.kinds.${provider.kind}`);
  }

  protected providerHint(providerId: string): string {
    const provider = this.providerById(providerId);
    if (provider === undefined) {
      return t("providers.agent.hintLogin");
    }
    return t("providers.agent.hintProvider", { name: provider.name, kind: this.kindLabel(provider), cli: providerCli(provider.kind) });
  }

  /** A provider runs with exactly one CLI: the agent's capability follows it. */
  protected providerChanged(agent: AgentGroup): void {
    const provider = this.providerById(agent.controls.providerId.value);
    if (provider !== undefined) {
      agent.controls.capability.setValue(providerCli(provider.kind));
    }
  }

  private providerById(providerId: string): ModelProvider | undefined {
    return providerId === "" ? undefined : this.providers().find((provider) => provider.id === providerId);
  }

  protected help(mode: string): string {
    return permissionHelp(mode);
  }

  protected commandError(agent: AgentGroup): string | null {
    const control = agent.controls.allowedCommands;
    if (!control.touched && !control.dirty) {
      return null;
    }
    const invalid = firstInvalidCommand(control.value);
    return invalid === undefined ? null : t("teams.agents.invalidCommand", { command: invalid });
  }

  protected aliasError(agent: AgentGroup): string | null {
    const control = agent.controls.repositoryAliases;
    if (!control.touched && !control.dirty) {
      return null;
    }
    const invalid = firstInvalidAlias(control.value);
    return invalid === undefined ? null : t("teams.agents.invalidAlias", { alias: invalid });
  }

  protected add(): void {
    this.agents().push(newAgentGroup());
  }

  protected remove(index: number): void {
    this.agents().removeAt(index);
  }
}
