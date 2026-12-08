import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { modelSuggestionsFor } from "@orca/protocol";
import { type AbstractControl, type FormArray, ReactiveFormsModule } from "@angular/forms";
import { visibleError } from "../auth/zod-validator";
import { FormField } from "../ui/form-field";
import { type AgentGroup, firstInvalidAlias, firstInvalidCommand, newAgentGroup, PERMISSION_MODE_OPTIONS, permissionHelp } from "./team-form";

/**
 * Editor für die Agents eines Teams (FR-TEAM-02): Name, Handle, Rolle, Capability und erlaubte Repositories.
 * Wird für Workspace-Vorlagen und für Projekt-Teams verwendet. Die Prüfung nutzt die Schemas aus `@orca/protocol`.
 */
@Component({
  selector: "orca-agents-editor",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FormField],
  template: `
    <div class="agents" data-testid="agents-editor">
      <h3>Agents</h3>
      @for (agent of agents().controls; track $index; let index = $index) {
        <fieldset class="agent" [formGroup]="agent" [attr.data-testid]="'agent-' + index">
          <legend>Agent {{ index + 1 }}</legend>
          <button type="button" class="btn btn-sm remove" (click)="remove(index)" [attr.aria-label]="'Agent ' + (index + 1) + ' entfernen'">Entfernen</button>
          <div class="row">
            <orca-form-field label="Name" [inputId]="'agent-' + index + '-name'" [error]="error(agent.controls.name)">
              <input [id]="'agent-' + index + '-name'" formControlName="name" autocomplete="off" />
            </orca-form-field>
            <orca-form-field label="Handle für @mentions" [inputId]="'agent-' + index + '-handle'" hint="Nur Kleinbuchstaben, Ziffern und Bindestriche, z. B. code-reviewer." [error]="error(agent.controls.handle)">
              <input [id]="'agent-' + index + '-handle'" formControlName="handle" autocomplete="off" />
            </orca-form-field>
          </div>
          <div class="row">
            <orca-form-field label="Benötigte Capability" [inputId]="'agent-' + index + '-capability'" hint="Z. B. claude oder codex. Der Job läuft auf einem Runner mit dieser Capability." [error]="error(agent.controls.capability)">
              <input [id]="'agent-' + index + '-capability'" formControlName="capability" autocomplete="off" />
            </orca-form-field>
            <orca-form-field label="Erlaubte Repositories" [inputId]="'agent-' + index + '-repos'" hint="Aliasse, durch Komma getrennt. Leer bedeutet: alle Repositories des Projekts." [error]="aliasError(agent)">
              <input [id]="'agent-' + index + '-repos'" formControlName="repositoryAliases" autocomplete="off" />
            </orca-form-field>
          </div>
          <orca-form-field
            label="Modell (optional)"
            [inputId]="'agent-' + index + '-model'"
            hint="Leer lassen für den Standard der CLI. Vorschläge passen zur Capability; jeder Modellname der CLI geht, z. B. sonnet oder claude-sonnet-5-5."
            [error]="error(agent.controls.model)"
          >
            <input [id]="'agent-' + index + '-model'" formControlName="model" autocomplete="off" placeholder="Standard der CLI" [attr.list]="'agent-' + index + '-models'" />
            <datalist [id]="'agent-' + index + '-models'">
              @for (model of suggestions(agent.controls.capability.value); track model) {
                <option [value]="model"></option>
              }
            </datalist>
          </orca-form-field>
          <orca-form-field label="Rolle bzw. Prompt-Ergänzung" [inputId]="'agent-' + index + '-role'" [error]="error(agent.controls.rolePrompt)">
            <textarea [id]="'agent-' + index + '-role'" formControlName="rolePrompt" rows="3"></textarea>
          </orca-form-field>
          <orca-form-field label="Berechtigung" [inputId]="'agent-' + index + '-mode'" [hint]="help(agent.controls.permissionMode.value)">
            <select [id]="'agent-' + index + '-mode'" formControlName="permissionMode">
              @for (option of permissionOptions; track option.value) {
                <option [value]="option.value">{{ option.label }}</option>
              }
            </select>
          </orca-form-field>
          @if (agent.controls.permissionMode.value === "edit_and_run") {
            <orca-form-field label="Freigegebene Befehle" [inputId]="'agent-' + index + '-commands'" hint="Ein Befehl pro Zeile, z. B. pnpm test oder npm run build. Erlaubt ist, was mit diesem Anfang beginnt." [error]="commandError(agent)">
              <textarea [id]="'agent-' + index + '-commands'" formControlName="allowedCommands" rows="3"></textarea>
            </orca-form-field>
          }
        </fieldset>
      } @empty {
        <p class="hint">Noch keine Agents. Ein Team ohne Agent kann keine Aufträge übernehmen.</p>
      }
      <button type="button" class="btn btn-sm add" (click)="add()">+ Agent hinzufügen</button>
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
  readonly agents = input.required<FormArray<AgentGroup>>();

  protected readonly permissionOptions = PERMISSION_MODE_OPTIONS;

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
  }

  /** Modellvorschläge zur eingetragenen Capability (z. B. Aliase von Claude oder die Modelle der Codex CLI). */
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
    return invalid === undefined ? null : `Ungültiger Befehl «${invalid}»: nur Buchstaben, Ziffern und . _ / : = @ + -, keine Zeilenumbrüche oder Shell-Operatoren.`;
  }

  protected aliasError(agent: AgentGroup): string | null {
    const control = agent.controls.repositoryAliases;
    if (!control.touched && !control.dirty) {
      return null;
    }
    const invalid = firstInvalidAlias(control.value);
    return invalid === undefined ? null : `Ungültiger Alias «${invalid}»: nur Kleinbuchstaben, Ziffern und Bindestriche.`;
  }

  protected add(): void {
    this.agents().push(newAgentGroup());
  }

  protected remove(index: number): void {
    this.agents().removeAt(index);
  }
}
