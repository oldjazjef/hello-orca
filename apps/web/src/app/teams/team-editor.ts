import { ChangeDetectionStrategy, Component, computed, input, OnInit, output, signal } from "@angular/core";
import { type AbstractControl, FormArray, ReactiveFormsModule } from "@angular/forms";
import type { TeamInput } from "@orca/protocol";
import { visibleError } from "../auth/zod-validator";
import { MentionField, type MentionScope } from "../chat/mention-field";
import { t } from "../i18n/i18n";
import { FormField } from "../ui/form-field";
import { AgentsEditor } from "./agents-editor";
import { buildTeamInput, EMPTY_TEAM, newAgentGroup, newTeamGroup, type TeamFormSource, type TeamGroup } from "./team-form";

/**
 * Edits a team: name, handle, task, goal, description, way of working and the agents. Used for
 * workspace templates and project teams (FR-TEAM-01/03). It only saves after validation with
 * `TeamInput` from `@orca/protocol`; errors appear below the form.
 */
@Component({
  selector: "orca-team-editor",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, AgentsEditor, FormField, MentionField],
  template: `
    <form class="form team-editor" [formGroup]="form" (ngSubmit)="submit()" novalidate data-testid="team-editor">
      <div class="row">
        <orca-form-field [label]="t('teams.editor.name')" inputId="team-name" [error]="error(form.controls.name)">
          <input id="team-name" formControlName="name" autocomplete="off" />
        </orca-form-field>
        <orca-form-field [label]="t('teams.editor.handle')" inputId="team-handle" [hint]="t('teams.editor.handleHintTeam')" [error]="error(form.controls.handle)">
          <input id="team-handle" formControlName="handle" autocomplete="off" />
        </orca-form-field>
      </div>
      @if (scope() !== null) {
        <p class="hint">{{ t("chat.composer.context.fieldHint") }}</p>
      }
      <orca-form-field [label]="t('teams.editor.task')" inputId="team-task">
        <textarea id="team-task" formControlName="task" rows="2" [orcaMentions]="scope()"></textarea>
      </orca-form-field>
      <orca-form-field [label]="t('teams.editor.goal')" inputId="team-goal">
        <textarea id="team-goal" formControlName="goal" rows="2" [orcaMentions]="scope()"></textarea>
      </orca-form-field>
      <orca-form-field [label]="t('teams.editor.description')" inputId="team-description">
        <textarea id="team-description" formControlName="description" rows="2" [orcaMentions]="scope()"></textarea>
      </orca-form-field>
      <orca-form-field [label]="t('teams.editor.workingMode')" inputId="team-working-mode">
        <textarea id="team-working-mode" formControlName="workingMode" rows="2" [orcaMentions]="scope()"></textarea>
      </orca-form-field>

      <orca-agents-editor [agents]="form.controls.agents" [workspaceId]="workspaceId()" [projectId]="projectId()" />

      @if (issues().length > 0) {
        <ul class="field-error" role="alert" data-testid="team-issues">
          @for (issue of issues(); track issue) {
            <li>{{ issue }}</li>
          }
        </ul>
      }
      <div class="save-bar">
        <button type="button" class="btn" (click)="cancelled.emit()">{{ t("teams.editor.cancel") }}</button>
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
  /** Initial values; empty for a new team. Taken over once at start. */
  readonly initial = input<TeamFormSource>(EMPTY_TEAM);
  readonly submitLabel = input(t("teams.editor.save"));
  readonly busy = input(false);
  /** Workspace whose model providers the agents can use. */
  readonly workspaceId = input<string | null>(null);
  /** Project whose references, boards and files the prompts can point to with `@`; `null` for a template. */
  readonly projectId = input<string | null>(null);
  readonly saved = output<TeamInput>();
  readonly cancelled = output();

  protected readonly t = t;
  protected readonly scope = computed<MentionScope | null>(() => {
    const workspaceId = this.workspaceId();
    const projectId = this.projectId();
    return workspaceId === null || projectId === null ? null : { workspaceId, projectId };
  });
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
      this.issues.set([t("teams.editor.checkMarked")]);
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
