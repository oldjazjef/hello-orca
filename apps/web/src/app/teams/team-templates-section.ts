import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { TeamInput, TeamTemplate } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { TeamEditor } from "./team-editor";
import { EMPTY_TEAM, teamSourceOf, type TeamFormSource } from "./team-form";

/**
 * Team-Vorlagen eines Workspaces (FR-TEAM-01): anlegen, bearbeiten und löschen. Nur für Owner und Admins; der Server
 * prüft die Rolle ebenfalls. Änderungen wirken nicht auf bestehende Projekt-Teams (FR-TEAM-06 ist «Could»).
 */
@Component({
  selector: "orca-team-templates",
  imports: [TeamEditor],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>Team-Vorlagen</h2>
    <p class="hint">Vorlagen werden in Projekte kopiert. Änderungen wirken nur auf neu instanziierte Teams.</p>
    @if (actionError(); as message) {
      <p class="field-error" role="alert" data-testid="template-error">{{ message }}</p>
    }
    @if (loadError(); as message) {
      <p class="field-error" role="alert">{{ message }}</p>
    }

    @if (templates().length === 0) {
      <p data-testid="no-template">Noch keine Vorlage.</p>
    }
    <ul class="template-list" data-testid="template-list">
      @for (template of templates(); track template.id) {
        <li>
          <strong>{{ template.name }}</strong>{{ " " }}<small>&#64;{{ template.handle }}</small>
          · {{ template.agents.length }} {{ template.agents.length === 1 ? "Agent" : "Agents" }}
          <div class="inline-actions">
            <button type="button" (click)="editingId.set(template.id)" [attr.aria-label]="template.name + ' bearbeiten'">Bearbeiten</button>
            <button type="button" (click)="remove(template)" [attr.aria-label]="template.name + ' löschen'">Löschen</button>
          </div>
          @if (editingId() === template.id) {
            <orca-team-editor submitLabel="Vorlage speichern" [initial]="sourceOf(template)" [busy]="saving()" (saved)="save(template.id, $event)" (cancelled)="editingId.set(null)" />
          }
        </li>
      }
    </ul>

    @if (editingId() === "new") {
      <h3>Neue Vorlage</h3>
      <orca-team-editor submitLabel="Vorlage anlegen" [initial]="emptyTeam" [busy]="saving()" (saved)="save(null, $event)" (cancelled)="editingId.set(null)" />
    } @else {
      <button type="button" (click)="editingId.set('new')">Neue Vorlage</button>
    }
  `,
  styles: `
    .template-list {
      list-style: none;
      padding: 0;
    }
    .template-list li {
      padding: 0.5rem 0;
      border-bottom: 1px solid var(--border);
    }
  `,
})
export class TeamTemplatesSection implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();

  protected readonly emptyTeam = EMPTY_TEAM;
  protected readonly templates = signal<readonly TeamTemplate[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly editingId = signal<string | null>(null);
  protected readonly saving = signal(false);

  ngOnInit(): void {
    this.api
      .listTeamTemplates(this.workspaceId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.templates.set(response.templates);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, "Die Vorlagen konnten nicht geladen werden."));
        },
      });
  }

  protected sourceOf(template: TeamTemplate): TeamFormSource {
    return teamSourceOf(template);
  }

  /** `templateId` `null` legt eine neue Vorlage an, sonst wird die bestehende überschrieben. */
  protected save(templateId: string | null, input: TeamInput): void {
    const workspaceId = this.workspaceId();
    this.saving.set(true);
    this.actionError.set(null);
    const request =
      templateId === null
        ? this.api.createTeamTemplate(workspaceId, input)
        : this.api.updateTeamTemplate(workspaceId, templateId, input);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (saved) => {
        this.saving.set(false);
        this.editingId.set(null);
        this.templates.update((current) =>
          current.some((template) => template.id === saved.id)
            ? current.map((template) => (template.id === saved.id ? saved : template))
            : [...current, saved].sort((a, b) => a.name.localeCompare(b.name, "de")),
        );
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.actionError.set(apiErrorMessage(error, "Die Vorlage konnte nicht gespeichert werden."));
      },
    });
  }

  protected remove(template: TeamTemplate): void {
    this.actionError.set(null);
    this.api
      .deleteTeamTemplate(this.workspaceId(), template.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.templates.update((current) => current.filter((existing) => existing.id !== template.id));
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, "Die Vorlage konnte nicht gelöscht werden."));
        },
      });
  }
}
