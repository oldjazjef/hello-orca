import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { modelSuggestionsFor } from "@orca/protocol";
import { type AbstractControl, type FormArray, ReactiveFormsModule } from "@angular/forms";
import { visibleError } from "../auth/zod-validator";
import { t } from "../i18n/i18n";
import { FormField } from "../ui/form-field";
import { type AgentGroup, firstInvalidAlias, firstInvalidCommand, newAgentGroup, permissionHelp, permissionModeOptions } from "./team-form";

/**
 * Editor for a team's agents (FR-TEAM-02): name, handle, role, capability and allowed repositories.
 * Used for workspace templates and project teams. Validation uses the schemas from `@orca/protocol`.
 */
@Component({
  selector: "orca-agents-editor",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FormField],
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
          <orca-form-field
            [label]="t('teams.agents.model')"
            [inputId]="'agent-' + index + '-model'"
            [hint]="t('teams.agents.modelHint')"
            [error]="error(agent.controls.model)"
          >
            <input [id]="'agent-' + index + '-model'" formControlName="model" autocomplete="off" [attr.placeholder]="t('teams.agents.modelPlaceholder')" [attr.list]="'agent-' + index + '-models'" />
            <datalist [id]="'agent-' + index + '-models'">
              @for (model of suggestions(agent.controls.capability.value); track model) {
                <option [value]="model"></option>
              }
            </datalist>
          </orca-form-field>
          <orca-form-field [label]="t('teams.agents.role')" [inputId]="'agent-' + index + '-role'" [error]="error(agent.controls.rolePrompt)">
            <textarea [id]="'agent-' + index + '-role'" formControlName="rolePrompt" rows="3"></textarea>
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

  protected readonly permissionOptions = permissionModeOptions;

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
  }

  /** Model suggestions for the entered capability (e.g. Claude aliases or the Codex CLI models). */
  protected suggestions(capability: string): readonly string[] {
    return modelSuggestionsFor(capability.trim());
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
