import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { CreateProjectRequest, type Project, type WorkspaceDetail } from "@orca/protocol";
import { catchError, filter, forkJoin, map, type Observable, of, switchMap, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { TeamTemplatesSection } from "../teams/team-templates-section";
import { ROLE_LABELS } from "./role-labels";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspace: WorkspaceDetail; readonly projects: readonly Project[] };

/** Ein Workspace: Projektliste und Formular für neue Projekte (FR-PRJ-01). */
@Component({
  selector: "orca-workspace-page",
  imports: [ReactiveFormsModule, RouterLink, TeamTemplatesSection],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status">Workspace wird geladen …</p>
      }
      @case ("error") {
        <p role="alert" class="error">Der Workspace wurde nicht gefunden oder konnte nicht geladen werden.</p>
        <a routerLink="/">Zur Startseite</a>
      }
      @case ("loaded") {
        <h1 data-testid="workspace-name">{{ current.workspace.name }}</h1>
        <p>
          Ihre Rolle: {{ roleLabel(current.workspace.role) }} ·
          <a [routerLink]="['/w', current.workspace.id, 'members']">Mitglieder und Einladungen</a> ·
          <a [routerLink]="['/w', current.workspace.id, 'hosts']">Hosts</a>
        </p>

        <h2>Projekte</h2>
        @if (current.projects.length === 0) {
          <p>In diesem Workspace gibt es noch keine Projekte.</p>
        } @else {
          <ul data-testid="project-list">
            @for (project of current.projects; track project.id) {
              <li>
                <a [routerLink]="['/w', current.workspace.id, 'p', project.id]">{{ project.name }}</a>
                @if (project.description !== "") {
                  <small> – {{ project.description }}</small>
                }
              </li>
            }
          </ul>
        }

        <h3>Neues Projekt</h3>
        <form class="form" [formGroup]="form" (ngSubmit)="create(current.workspace.id)" novalidate>
          <label for="project-name">Name</label>
          <input id="project-name" formControlName="name" />
          @if (error(form.controls.name); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          <label for="project-description">Beschreibung (optional)</label>
          <textarea id="project-description" rows="3" formControlName="description"></textarea>
          @if (error(form.controls.description); as message) {
            <p class="field-error" role="alert">{{ message }}</p>
          }
          @if (createError(); as message) {
            <p class="field-error" role="alert" data-testid="project-error">{{ message }}</p>
          }
          <button type="submit" [disabled]="creating()">Projekt erstellen</button>
        </form>

        @if (current.workspace.role !== "member") {
          <orca-team-templates [workspaceId]="current.workspace.id" />
        }
      }
    }
  `,
})
export class WorkspacePage {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly state = signal<PageState>({ kind: "loading" });
  protected readonly creating = signal(false);
  protected readonly createError = signal<string | null>(null);
  readonly form = inject(NonNullableFormBuilder).group({
    name: ["", zodValidator(CreateProjectRequest.shape.name)],
    description: ["", zodValidator(CreateProjectRequest.shape.description)],
  });

  constructor() {
    this.route.paramMap
      .pipe(
        map((params) => params.get("workspaceId")),
        filter((id) => id !== null),
        tap(() => {
          this.state.set({ kind: "loading" });
        }),
        switchMap((id): Observable<PageState> =>
          forkJoin([this.api.getWorkspace(id), this.api.listProjects(id)]).pipe(
            map(([workspace, projects]): PageState => ({ kind: "loaded", workspace, projects: projects.projects })),
            catchError(() => of<PageState>({ kind: "error" })),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((next) => {
        this.state.set(next);
      });
  }

  protected roleLabel(role: WorkspaceDetail["role"]): string {
    return ROLE_LABELS[role];
  }

  protected error(control: Parameters<typeof visibleError>[0]): string | null {
    return visibleError(control);
  }

  protected create(workspaceId: string): void {
    this.form.markAllAsTouched();
    const current = this.state();
    if (this.form.invalid || this.creating() || current.kind !== "loaded") {
      return;
    }
    this.creating.set(true);
    this.createError.set(null);
    this.api
      .createProject(workspaceId, this.form.getRawValue())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (project) => {
          this.creating.set(false);
          this.form.reset();
          this.state.set({ ...current, projects: [project, ...current.projects] });
        },
        error: (error: unknown) => {
          this.creating.set(false);
          this.createError.set(apiErrorMessage(error, "Das Projekt konnte nicht erstellt werden."));
        },
      });
  }
}
