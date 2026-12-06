import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type AbstractControl, NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { type InstantiateTemplateRequest, Handle, InstantiateTemplateRequest as InstantiateSchema, type ProjectTeam, type TeamInput, type TeamTemplate } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { TeamEditor } from "./team-editor";
import { teamSourceOf, type TeamFormSource } from "./team-form";

const optionalHandle = zodValidator(Handle);

/**
 * Teams eines Projekts (FR-TEAM-03): Team aus einer Workspace-Vorlage instanziieren, projektspezifisch anpassen
 * (Prompt-Felder und Agents) und entfernen. Vorlagen lesen alle Mitglieder.
 */
@Component({
  selector: "orca-project-teams",
  imports: [ReactiveFormsModule, TeamEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Teams</h2>
    @if (actionError(); as message) {
      <p class="field-error" role="alert" data-testid="team-error">{{ message }}</p>
    }
    @if (loadError(); as message) {
      <p class="field-error" role="alert">{{ message }}</p>
    }

    @if (teams().length === 0) {
      <p data-testid="no-teams">In diesem Projekt gibt es noch kein Team.</p>
    }
    @for (team of teams(); track team.id) {
      <article class="team" [attr.data-testid]="'project-team-' + team.handle">
        <h3>{{ team.name }} <small>&#64;{{ team.handle }}</small></h3>
        @if (team.description !== "") {
          <p>{{ team.description }}</p>
        }
        @if (team.templateId === null) {
          <p class="hint">Ohne aktuelle Vorlage (gelöscht oder nie aus einer Vorlage erstellt).</p>
        }
        @if (team.agents.length === 0) {
          <p class="hint">Keine Agents.</p>
        } @else {
          <table class="table">
            <thead><tr><th>Handle</th><th>Name</th><th>Capability</th><th>Repositories</th></tr></thead>
            <tbody>
              @for (agent of team.agents; track agent.id) {
                <tr>
                  <td><code>&#64;{{ agent.handle }}</code></td>
                  <td>{{ agent.name }}</td>
                  <td>{{ agent.capability }}</td>
                  <td>{{ agent.repositoryAliases.length === 0 ? "alle" : agent.repositoryAliases.join(", ") }}</td>
                </tr>
              }
            </tbody>
          </table>
        }
        @if (editingId() === team.id) {
          <orca-team-editor
            submitLabel="Team speichern"
            [initial]="sourceOf(team)"
            [busy]="saving()"
            (saved)="save(team, $event)"
            (cancelled)="editingId.set(null)"
          />
        } @else {
          <div class="inline-actions">
            <button type="button" (click)="editingId.set(team.id)" [attr.aria-label]="team.name + ' bearbeiten'">Bearbeiten</button>
            <button type="button" (click)="remove(team)" [attr.aria-label]="team.name + ' entfernen'">Entfernen</button>
          </div>
        }
      </article>
    }

    <h3>Team aus Vorlage hinzufügen</h3>
    @if (templates().length === 0) {
      <p class="hint" data-testid="no-templates">Im Workspace gibt es noch keine Vorlagen. Owner und Admins legen sie unter «Workspace» an.</p>
    } @else {
      <form class="form" [formGroup]="form" (ngSubmit)="instantiate()" novalidate data-testid="instantiate-form">
        <label for="template-select">Vorlage</label>
        <select id="template-select" formControlName="templateId">
          <option value="">Vorlage wählen …</option>
          @for (template of templates(); track template.id) {
            <option [value]="template.id">{{ template.name }} (&#64;{{ template.handle }})</option>
          }
        </select>
        @if (error(form.controls.templateId); as message) {
          <p class="field-error" role="alert">{{ message }}</p>
        }
        <label for="team-handle-override">Handle im Projekt (optional)</label>
        <input id="team-handle-override" formControlName="handle" autocomplete="off" />
        <p class="hint">Nur nötig, wenn der Handle der Vorlage im Projekt schon vergeben ist.</p>
        @if (error(form.controls.handle); as message) {
          <p class="field-error" role="alert">{{ message }}</p>
        }
        <button type="submit" [disabled]="adding()">Team hinzufügen</button>
      </form>
    }
  `,
})
export class ProjectTeamsSection implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  protected readonly teams = signal<readonly ProjectTeam[]>([]);
  protected readonly templates = signal<readonly TeamTemplate[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly editingId = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly adding = signal(false);

  readonly form = inject(NonNullableFormBuilder).group({
    templateId: ["", zodValidator(InstantiateSchema.shape.templateId)],
    handle: ["", [(control: AbstractControl) => (control.value === "" ? null : optionalHandle(control))]],
  });

  ngOnInit(): void {
    const workspaceId = this.workspaceId();
    const projectId = this.projectId();
    this.api
      .listProjectTeams(workspaceId, projectId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.teams.set(response.teams);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, "Die Teams konnten nicht geladen werden."));
        },
      });
    this.api
      .listTeamTemplates(workspaceId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.templates.set(response.templates);
        },
        error: () => {
          this.templates.set([]);
        },
      });
  }

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
  }

  protected sourceOf(team: ProjectTeam): TeamFormSource {
    return teamSourceOf(team);
  }

  protected instantiate(): void {
    this.form.markAllAsTouched();
    const parsed = InstantiateSchema.safeParse({
      templateId: this.form.controls.templateId.value,
      ...(this.form.controls.handle.value === "" ? {} : { handle: this.form.controls.handle.value }),
    });
    if (!parsed.success || this.adding()) {
      return;
    }
    const request: InstantiateTemplateRequest = parsed.data;
    this.adding.set(true);
    this.actionError.set(null);
    this.api
      .instantiateTeamTemplate(this.workspaceId(), this.projectId(), request)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (team) => {
          this.adding.set(false);
          this.form.reset();
          this.teams.update((current) => [...current, team].sort((a, b) => a.name.localeCompare(b.name, "de")));
        },
        error: (error: unknown) => {
          this.adding.set(false);
          this.actionError.set(apiErrorMessage(error, "Das Team konnte nicht hinzugefügt werden."));
        },
      });
  }

  protected save(team: ProjectTeam, input: TeamInput): void {
    this.saving.set(true);
    this.actionError.set(null);
    this.api
      .updateProjectTeam(this.workspaceId(), this.projectId(), team.id, input)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.saving.set(false);
          this.editingId.set(null);
          this.teams.update((current) => current.map((existing) => (existing.id === updated.id ? updated : existing)));
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.actionError.set(apiErrorMessage(error, "Das Team konnte nicht gespeichert werden."));
        },
      });
  }

  protected remove(team: ProjectTeam): void {
    this.actionError.set(null);
    this.api
      .deleteProjectTeam(this.workspaceId(), this.projectId(), team.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.teams.update((current) => current.filter((existing) => existing.id !== team.id));
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, "Das Team konnte nicht entfernt werden."));
        },
      });
  }
}
