import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type AbstractControl, NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { type InstantiateTemplateRequest, Handle, InstantiateTemplateRequest as InstantiateSchema, type ProjectTeam, type TeamInput, type TeamTemplate } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { formatLocale, t } from "../i18n/i18n";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { Avatar } from "../ui/avatar";
import { Dialog } from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { TeamEditor } from "./team-editor";
import { teamSourceOf, type TeamFormSource } from "./team-form";

const optionalHandle = zodValidator(Handle);

/**
 * Teams of a project (FR-TEAM-03): create a team from a workspace template, adapt it to the project
 * (prompt fields and agents) and remove it. All members can read templates.
 */
@Component({
  selector: "orca-project-teams",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TeamEditor, Avatar, Dialog, FormField],
  template: `
    <section class="stack" aria-labelledby="teams-heading">
      <div>
        <h2 id="teams-heading">{{ t("teams.project.heading") }}</h2>
        <p class="hint">{{ t("teams.project.hint") }}</p>
      </div>
      @if (actionError(); as message) {
        <p class="field-error" role="alert" data-testid="team-error">{{ message }}</p>
      }
      @if (loadError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }

      @if (teams().length === 0) {
        <p data-testid="no-teams" class="hint">{{ t("teams.project.none") }}</p>
      }
      @for (team of teams(); track team.id) {
        <article class="card team" [attr.data-testid]="'project-team-' + team.handle">
          <orca-avatar [name]="team.name" size="lg" />
          <div class="info">
            <h3>{{ team.name }} <span class="mention">&#64;{{ team.handle }}</span></h3>
            @if (team.description !== "") {
              <p class="muted">{{ team.description }}</p>
            }
            @if (team.templateId === null) {
              <p class="hint">{{ t("teams.project.noTemplate") }}</p>
            }
            @if (team.agents.length === 0) {
              <p class="hint">{{ t("teams.project.noAgents") }}</p>
            } @else {
              <ul class="chips" [attr.aria-label]="t('teams.project.agentsOfTeam')">
                @for (agent of team.agents; track agent.id) {
                  <li class="chip" [attr.title]="agent.name + ' · ' + repositoriesText(agent.repositoryAliases)">
                    <orca-avatar [name]="agent.name" size="sm" />&#64;{{ agent.handle }} · {{ agent.capability }}@if (agent.model !== null) { · {{ agent.model }} }@if (agent.effort !== null) { · {{ agent.effort }} }
                  </li>
                }
              </ul>
            }
          </div>
          <div class="inline-actions">
            <button type="button" class="btn" (click)="editingId.set(team.id)" [attr.aria-label]="t('teams.project.editAria', { name: team.name })">{{ t("teams.project.edit") }}</button>
            <button type="button" class="btn btn-ghost" (click)="remove(team)" [attr.aria-label]="t('teams.project.removeAria', { name: team.name })">{{ t("teams.project.remove") }}</button>
          </div>
        </article>
      }

      <div class="card card--dashed add">
        <button type="button" class="btn btn-ghost" (click)="addOpen.set(true)" data-testid="add-team">{{ t("teams.project.addFromTemplate") }}</button>
      </div>
    </section>

    @if (editingTeam(); as team) {
      <orca-dialog [heading]="t('teams.project.editHeading')" [wide]="true" (closed)="editingId.set(null)">
        <orca-team-editor [workspaceId]="workspaceId()" [projectId]="projectId()" [submitLabel]="t('teams.project.saveTeam')" [initial]="sourceOf(team)" [busy]="saving()" (saved)="save(team, $event)" (cancelled)="editingId.set(null)" />
      </orca-dialog>
    }

    @if (addOpen()) {
      <orca-dialog [heading]="t('teams.project.addHeading')" (closed)="addOpen.set(false)">
        @if (templates().length === 0) {
          <p class="hint" data-testid="no-templates">{{ t("teams.project.noTemplates") }}</p>
        } @else {
          <form class="form" [formGroup]="form" (ngSubmit)="instantiate()" novalidate data-testid="instantiate-form">
            <orca-form-field [label]="t('teams.project.template')" inputId="template-select" [error]="error(form.controls.templateId)">
              <select id="template-select" formControlName="templateId">
                <option value="">{{ t("teams.project.chooseTemplate") }}</option>
                @for (template of templates(); track template.id) {
                  <option [value]="template.id">{{ template.name }} (&#64;{{ template.handle }})</option>
                }
              </select>
            </orca-form-field>
            <orca-form-field [label]="t('teams.project.handleOverride')" inputId="team-handle-override" [hint]="t('teams.project.handleOverrideHint')" [error]="error(form.controls.handle)">
              <input id="team-handle-override" formControlName="handle" autocomplete="off" />
            </orca-form-field>
            <div class="save-bar">
              <button type="button" class="btn" (click)="addOpen.set(false)">{{ t("teams.project.cancel") }}</button>
              <button type="submit" class="btn btn-primary" [disabled]="adding()">{{ t("teams.project.addTeam") }}</button>
            </div>
          </form>
        }
      </orca-dialog>
    }
  `,
  styles: `
    .team {
      display: flex;
      align-items: flex-start;
      gap: calc(var(--spacing) * 4);
    }
    .info {
      flex: 1;
      min-inline-size: 0;
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .mention {
      padding: 0 0.3rem;
      border-radius: calc(var(--radius) / 2);
      background: var(--accent);
      color: var(--accent-foreground);
      font-size: var(--text-sm);
      font-weight: 500;
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
      list-style: none;
      margin: calc(var(--spacing) * 1) 0 0;
      padding: 0;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 1.5);
      padding: calc(var(--spacing) * 0.5) calc(var(--spacing) * 2.5) calc(var(--spacing) * 0.5) calc(var(--spacing) * 1);
      border: var(--border-width) solid var(--border);
      border-radius: var(--pill-radius);
      background: var(--background);
      font-size: var(--text-sm);
    }
    .add {
      display: grid;
      place-items: center;
      padding-block: calc(var(--spacing) * 3);
    }
    @media (max-width: 40rem) {
      .team {
        flex-wrap: wrap;
      }
      .info {
        flex: 1 1 8rem;
      }
      .team .inline-actions {
        inline-size: 100%;
      }
      .chip {
        white-space: nowrap;
      }
    }
  `,
})
export class ProjectTeamsSection implements OnInit {
  protected readonly t = t;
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
  protected readonly addOpen = signal(false);
  protected readonly editingTeam = computed(() => this.teams().find((team) => team.id === this.editingId()));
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
          this.loadError.set(apiErrorMessage(error, t("teams.project.loadFailed")));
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

  protected repositoriesText(aliases: readonly string[]): string {
    return aliases.length === 0 ? t("teams.project.allRepositories") : aliases.join(", ");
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
          this.addOpen.set(false);
          this.form.reset();
          this.teams.update((current) => [...current, team].sort((a, b) => a.name.localeCompare(b.name, formatLocale())));
        },
        error: (error: unknown) => {
          this.adding.set(false);
          this.actionError.set(apiErrorMessage(error, t("teams.project.addFailed")));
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
          this.actionError.set(apiErrorMessage(error, t("teams.project.saveFailed")));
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
          this.actionError.set(apiErrorMessage(error, t("teams.project.removeFailed")));
        },
      });
  }
}
