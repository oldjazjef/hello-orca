import { ChangeDetectionStrategy, Component, input, OnInit, output, signal } from "@angular/core";
import { type AbstractControl, FormArray, ReactiveFormsModule } from "@angular/forms";
import type { TeamInput } from "@orca/protocol";
import { visibleError } from "../auth/zod-validator";
import { FormField } from "../ui/form-field";
import { AgentsEditor } from "./agents-editor";
import { buildTeamInput, EMPTY_TEAM, newAgentGroup, newTeamGroup, type TeamFormSource, type TeamGroup } from "./team-form";

/**
 * Bearbeitet ein Team: Name, Handle, Aufgabe, Ziel, Beschreibung, Arbeitsweise und die Agents. Wird für
 * Workspace-Vorlagen und für Projekt-Teams verwendet (FR-TEAM-01/03). Gespeichert wird erst nach der Prüfung
 * mit `TeamInput` aus `@orca/protocol`; Fehler stehen unter dem Formular.
 */
@Component({
  selector: "orca-team-editor",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, AgentsEditor, FormField],
  template: `
    <form class="form team-editor" [formGroup]="form" (ngSubmit)="submit()" novalidate data-testid="team-editor">
      <div class="row">
        <orca-form-field label="Name des Teams" inputId="team-name" [error]="error(form.controls.name)">
          <input id="team-name" formControlName="name" autocomplete="off" />
        </orca-form-field>
        <orca-form-field label="Handle für @mentions" inputId="team-handle" hint="Nur Kleinbuchstaben, Ziffern und Bindestriche, z. B. grafik." [error]="error(form.controls.handle)">
          <input id="team-handle" formControlName="handle" autocomplete="off" />
        </orca-form-field>
      </div>
      <orca-form-field label="Aufgabe" inputId="team-task">
        <textarea id="team-task" formControlName="task" rows="2"></textarea>
      </orca-form-field>
      <orca-form-field label="Ziel" inputId="team-goal">
        <textarea id="team-goal" formControlName="goal" rows="2"></textarea>
      </orca-form-field>
      <orca-form-field label="Beschreibung" inputId="team-description">
        <textarea id="team-description" formControlName="description" rows="2"></textarea>
      </orca-form-field>
      <orca-form-field label="Arbeitsweise" inputId="team-working-mode">
        <textarea id="team-working-mode" formControlName="workingMode" rows="2"></textarea>
      </orca-form-field>

      <orca-agents-editor [agents]="form.controls.agents" />

      @if (issues().length > 0) {
        <ul class="field-error" role="alert" data-testid="team-issues">
          @for (issue of issues(); track issue) {
            <li>{{ issue }}</li>
          }
        </ul>
      }
      <div class="save-bar">
        <button type="button" class="btn" (click)="cancelled.emit()">Abbrechen</button>
        <button type="submit" class="btn btn-primary" [disabled]="busy()">{{ submitLabel() }}</button>
      </div>
    </form>
  `,
  styles: `
    .row {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--stack-gap);
      align-items: start;
    }
    @media (max-width: 40rem) {
      .row {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `,
})
export class TeamEditor implements OnInit {
  /** Startwerte; leer für ein neues Team. Wird beim Start einmal übernommen. */
  readonly initial = input<TeamFormSource>(EMPTY_TEAM);
  readonly submitLabel = input("Speichern");
  readonly busy = input(false);
  readonly saved = output<TeamInput>();
  readonly cancelled = output();

  protected readonly form: TeamGroup = newTeamGroup();
  protected readonly issues = signal<readonly string[]>([]);

  ngOnInit(): void {
    const team = this.initial();
    this.form.patchValue({
      name: team.name,
      handle: team.handle,
      task: team.task,
      goal: team.goal,
      description: team.description,
      workingMode: team.workingMode,
    });
    this.form.setControl("agents", new FormArray(team.agents.map((agent) => newAgentGroup(agent))));
  }

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
  }

  protected submit(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      this.issues.set(["Bitte die markierten Felder prüfen."]);
      return;
    }
    const result = buildTeamInput(this.form.getRawValue());
    if (!result.ok) {
      this.issues.set(result.messages);
      return;
    }
    this.issues.set([]);
    this.saved.emit(result.value);
  }
}
