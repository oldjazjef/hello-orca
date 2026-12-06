import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { type AbstractControl, type FormArray, ReactiveFormsModule } from "@angular/forms";
import { visibleError } from "../auth/zod-validator";
import { type AgentGroup, firstInvalidAlias, newAgentGroup } from "./team-form";

/**
 * Editor für die Agents eines Teams (FR-TEAM-02): Name, Handle, Rolle, Capability und erlaubte Repositories.
 * Wird für Workspace-Vorlagen und für Projekt-Teams verwendet. Die Prüfung nutzt die Schemas aus `@orca/protocol`.
 */
@Component({
  selector: "orca-agents-editor",
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="agents" data-testid="agents-editor">
      <h3>Agents</h3>
      @for (agent of agents().controls; track $index; let index = $index) {
        <fieldset class="agent" [formGroup]="agent" [attr.data-testid]="'agent-' + index">
          <legend>Agent {{ index + 1 }}</legend>
          <label [attr.for]="'agent-' + index + '-name'">Name</label>
          <input [id]="'agent-' + index + '-name'" formControlName="name" autocomplete="off" />
          @if (error(agent.controls.name); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }

          <label [attr.for]="'agent-' + index + '-handle'">Handle für @mentions</label>
          <input [id]="'agent-' + index + '-handle'" formControlName="handle" autocomplete="off" />
          <p class="hint">Nur Kleinbuchstaben, Ziffern und Bindestriche, z. B. code-reviewer.</p>
          @if (error(agent.controls.handle); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }

          <label [attr.for]="'agent-' + index + '-capability'">Benötigte Capability</label>
          <input [id]="'agent-' + index + '-capability'" formControlName="capability" autocomplete="off" />
          <p class="hint">Z. B. claude oder codex. Der Job läuft auf einem Runner mit dieser Capability.</p>
          @if (error(agent.controls.capability); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }

          <label [attr.for]="'agent-' + index + '-role'">Rolle bzw. Prompt-Ergänzung</label>
          <textarea [id]="'agent-' + index + '-role'" formControlName="rolePrompt" rows="3"></textarea>
          @if (error(agent.controls.rolePrompt); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }

          <label [attr.for]="'agent-' + index + '-repos'">Erlaubte Repositories</label>
          <input [id]="'agent-' + index + '-repos'" formControlName="repositoryAliases" autocomplete="off" />
          <p class="hint">Aliasse, durch Komma getrennt. Leer bedeutet: alle Repositories des Projekts.</p>
          @if (aliasError(agent); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }

          <button type="button" (click)="remove(index)" [attr.aria-label]="'Agent ' + (index + 1) + ' entfernen'">Entfernen</button>
        </fieldset>
      } @empty {
        <p class="hint">Noch keine Agents. Ein Team ohne Agent kann keine Aufträge übernehmen.</p>
      }
      <button type="button" (click)="add()">Agent hinzufügen</button>
    </div>
  `,
  styles: `
    .agent {
      display: grid;
      gap: 0.25rem;
      max-width: 28rem;
      margin: 0.5rem 0;
    }
    .agent input,
    .agent textarea {
      font: inherit;
      padding: 0.375rem;
    }
  `,
})
export class AgentsEditor {
  readonly agents = input.required<FormArray<AgentGroup>>();

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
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
