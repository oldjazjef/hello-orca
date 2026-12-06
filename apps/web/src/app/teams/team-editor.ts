import { ChangeDetectionStrategy, Component, input, OnInit, output, signal } from "@angular/core";
import { type AbstractControl, FormArray, ReactiveFormsModule } from "@angular/forms";
import type { TeamInput } from "@orca/protocol";
import { visibleError } from "../auth/zod-validator";
import { AgentsEditor } from "./agents-editor";
import { buildTeamInput, EMPTY_TEAM, newAgentGroup, newTeamGroup, type TeamFormSource, type TeamGroup } from "./team-form";

/**
 * Bearbeitet ein Team: Name, Handle, Aufgabe, Ziel, Beschreibung, Arbeitsweise und die Agents. Wird für
 * Workspace-Vorlagen und für Projekt-Teams verwendet (FR-TEAM-01/03). Gespeichert wird erst nach der Prüfung
 * mit `TeamInput` aus `@orca/protocol`; Fehler stehen unter dem Formular.
 */
@Component({
  selector: "orca-team-editor",
  imports: [ReactiveFormsModule, AgentsEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="form team-editor" [formGroup]="form" (ngSubmit)="submit()" novalidate data-testid="team-editor">
      <label for="team-name">Name des Teams</label>
      <input id="team-name" formControlName="name" autocomplete="off" />
      @if (error(form.controls.name); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }

      <label for="team-handle">Handle für @mentions</label>
      <input id="team-handle" formControlName="handle" autocomplete="off" />
      <p class="hint">Nur Kleinbuchstaben, Ziffern und Bindestriche, z. B. grafik.</p>
      @if (error(form.controls.handle); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }

      <label for="team-task">Aufgabe</label>
      <textarea id="team-task" formControlName="task" rows="2"></textarea>
      <label for="team-goal">Ziel</label>
      <textarea id="team-goal" formControlName="goal" rows="2"></textarea>
      <label for="team-description">Beschreibung</label>
      <textarea id="team-description" formControlName="description" rows="2"></textarea>
      <label for="team-working-mode">Arbeitsweise</label>
      <textarea id="team-working-mode" formControlName="workingMode" rows="2"></textarea>

      <orca-agents-editor [agents]="form.controls.agents" />

      @if (issues().length > 0) {
        <ul class="field-error" role="alert" data-testid="team-issues">
          @for (issue of issues(); track issue) {
            <li>{{ issue }}</li>
          }
        </ul>
      }
      <div class="inline-actions">
        <button type="submit" [disabled]="busy()">{{ submitLabel() }}</button>
        <button type="button" (click)="cancelled.emit()">Abbrechen</button>
      </div>
    </form>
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
