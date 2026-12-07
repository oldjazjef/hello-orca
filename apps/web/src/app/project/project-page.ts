import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { type AbstractControl, NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { AddRepositoryRequest, DefaultBranch, type ProjectDetail, type Repository } from "@orca/protocol";
import { catchError, filter, map, of, switchMap, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { visibleError, zodValidator } from "../auth/zod-validator";
import { ProjectChat } from "../chat/project-chat";
import { RunnerSection } from "../host/runner-section";
import { WorkspaceState } from "../workspace/workspace-state";
import { CoordinatorSettingsSection } from "./coordinator-settings-section";
import { MergeSettingsSection } from "./merge-settings-section";
import { ProjectFilesSection } from "./project-files-section";
import { type ProjectTabItem, ProjectTabs } from "./project-tabs";
import { ProjectTeamsSection } from "../teams/project-teams-section";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspaceId: string; readonly project: ProjectDetail };

/** Die Reiter der Projektseite; `id` steht in der URL als `?tab=…`. */
const PROJECT_TABS: readonly ProjectTabItem[] = [
  { id: "chat", label: "Chat" },
  { id: "teams", label: "Teams" },
  { id: "runner", label: "Runner" },
  { id: "repositories", label: "Repositories" },
  { id: "files", label: "Ablage" },
  { id: "settings", label: "Einstellungen" },
];

/** Der Reiter, der ohne oder mit unbekanntem `tab`-Parameter gezeigt wird. */
const DEFAULT_TAB = "chat";

/** `true`, wenn `value` die ID eines Reiters ist (Typschutz für den Query-Parameter). */
function isTabId(value: string | null): value is string {
  return value !== null && PROJECT_TABS.some((tab) => tab.id === value);
}

/**
 * Projekt mit seinen Reitern (Chat, Teams, Runner, Repositories, Einstellungen; FR-REPO-01/02). Der Reiter steht im
 * Parameter `tab` der URL, damit Neuladen und Zurück funktionieren. Alle Tafeln bleiben im DOM, damit der Chat beim
 * Wechsel erhalten bleibt. Der Reiter Einstellungen fehlt nur, wenn die Rolle bekannt ist und nicht Owner oder Admin
 * ist; sonst zeigt die Seite ihn und der Server prüft. Der Alias wird im Runner als Ordnername verwendet.
 */
@Component({
  selector: "orca-project-page",
  imports: [
    ReactiveFormsModule,
    RouterLink,
    ProjectChat,
    RunnerSection,
    ProjectTeamsSection,
    MergeSettingsSection,
    CoordinatorSettingsSection,
    ProjectTabs,
    ProjectFilesSection,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status">Projekt wird geladen …</p>
      }
      @case ("error") {
        <p role="alert" class="error">Das Projekt wurde nicht gefunden oder konnte nicht geladen werden.</p>
        <a routerLink="/">Zur Startseite</a>
      }
      @case ("loaded") {
        <p><a [routerLink]="['/w', current.workspaceId]">« Zurück zum Workspace</a></p>
        <h1 data-testid="project-name">{{ current.project.name }}</h1>
        @if (current.project.description !== "") {
          <p>{{ current.project.description }}</p>
        }

        <orca-project-tabs [tabs]="tabs()" [active]="activeTab()" (selected)="selectTab($event)" />

        <section id="panel-chat" role="tabpanel" aria-labelledby="tab-chat" [hidden]="activeTab() !== 'chat'">
          <orca-project-chat [workspaceId]="current.workspaceId" [projectId]="current.project.id" />
        </section>

        <section id="panel-teams" role="tabpanel" aria-labelledby="tab-teams" [hidden]="activeTab() !== 'teams'">
          <orca-project-teams [workspaceId]="current.workspaceId" [projectId]="current.project.id" />
        </section>

        <section id="panel-runner" role="tabpanel" aria-labelledby="tab-runner" [hidden]="activeTab() !== 'runner'">
          <orca-runner-section [workspaceId]="current.workspaceId" [projectId]="current.project.id" />
        </section>

        <section id="panel-files" role="tabpanel" aria-labelledby="tab-files" [hidden]="activeTab() !== 'files'">
          @if (activeTab() === "files") {
            <orca-project-files [workspaceId]="current.workspaceId" [projectId]="current.project.id" />
          }
        </section>

        <section id="panel-repositories" role="tabpanel" aria-labelledby="tab-repositories" [hidden]="activeTab() !== 'repositories'">
          <h2>Repositories</h2>
          @if (actionError(); as message) {
            <p class="field-error" role="alert" data-testid="repo-action-error">{{ message }}</p>
          }
          @if (current.project.repositories.length === 0) {
            <p>Diesem Projekt ist noch kein Repository zugeordnet.</p>
          } @else {
            <table class="table" data-testid="repo-list">
              <thead>
                <tr><th>Alias</th><th>URL</th><th>Branch</th><th></th></tr>
              </thead>
              <tbody>
                @for (repository of current.project.repositories; track repository.id) {
                  <tr>
                    <td><code>{{ repository.alias }}</code></td>
                    <td>{{ repository.url }}</td>
                    <td>{{ repository.defaultBranch }}</td>
                    <td><button type="button" (click)="remove(current.workspaceId, repository)">Entfernen</button></td>
                  </tr>
                }
              </tbody>
            </table>
          }

          <h3>Repository hinzufügen</h3>
          <form class="form" [formGroup]="form" (ngSubmit)="add(current.workspaceId, current.project)" novalidate>
            <label for="repo-alias">Alias</label>
            <input id="repo-alias" formControlName="alias" autocomplete="off" />
            <p class="hint">Dient im Runner als Ordnername, z. B. game-client. Nur Kleinbuchstaben, Ziffern und Bindestriche.</p>
            @if (error(form.controls.alias); as message) {
              <p class="field-error" role="alert">{{ message }}</p>
            }
            <label for="repo-url">Git-URL</label>
            <input id="repo-url" formControlName="url" autocomplete="off" />
            <p class="hint">https://… oder git@host:pfad/repo.git. Keine Zugangsdaten in der URL eingeben.</p>
            @if (error(form.controls.url); as message) {
              <p class="field-error" role="alert">{{ message }}</p>
            }
            <label for="repo-branch">Default-Branch</label>
            <input id="repo-branch" formControlName="defaultBranch" autocomplete="off" />
            @if (error(form.controls.defaultBranch); as message) {
              <p class="field-error" role="alert">{{ message }}</p>
            }
            @if (addError(); as message) {
              <p class="field-error" role="alert" data-testid="repo-error">{{ message }}</p>
            }
            <button type="submit" [disabled]="adding()">Repository hinzufügen</button>
          </form>
        </section>

        @if (showSettings()) {
          <section id="panel-settings" role="tabpanel" aria-labelledby="tab-settings" [hidden]="activeTab() !== 'settings'">
            <orca-merge-settings [workspaceId]="current.workspaceId" [projectId]="current.project.id" />
            <orca-coordinator-settings [workspaceId]="current.workspaceId" [projectId]="current.project.id" />
          </section>
        }
      }
    }
  `,
})
export class ProjectPage {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly workspaceState = inject(WorkspaceState);

  protected readonly state = signal<PageState>({ kind: "loading" });
  protected readonly adding = signal(false);
  protected readonly addError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  private readonly requestedTab = toSignal(this.route.queryParamMap.pipe(map((params) => params.get("tab"))), { initialValue: null });

  /** Einstellungen sehen Owner und Admins; ist die Rolle nicht bekannt, zeigt die Seite den Reiter und der Server prüft. */
  protected readonly showSettings = computed(() => {
    const current = this.state();
    if (current.kind !== "loaded") {
      return true;
    }
    const role = this.workspaceState.workspaces().find((workspace) => workspace.id === current.workspaceId)?.role;
    return role === undefined || role === "owner" || role === "admin";
  });

  protected readonly tabs = computed(() => PROJECT_TABS.filter((tab) => tab.id !== "settings" || this.showSettings()));

  /** Der Reiter aus der URL, sofern er sichtbar ist; sonst der Standardreiter. */
  protected readonly activeTab = computed(() => {
    const requested = this.requestedTab();
    return isTabId(requested) && this.tabs().some((tab) => tab.id === requested) ? requested : DEFAULT_TAB;
  });

  // Dieselben Schemas wie auf dem Server (@orca/protocol), damit Client und Server gleich prüfen.
  readonly form = inject(NonNullableFormBuilder).group({
    alias: ["", zodValidator(AddRepositoryRequest.shape.alias)],
    url: ["", zodValidator(AddRepositoryRequest.shape.url)],
    defaultBranch: ["main", zodValidator(DefaultBranch)],
  });

  constructor() {
    this.route.paramMap
      .pipe(
        map((params) => ({ workspaceId: params.get("workspaceId"), projectId: params.get("projectId") })),
        filter((ids) => ids.workspaceId !== null && ids.projectId !== null),
        tap(() => {
          this.state.set({ kind: "loading" });
        }),
        switchMap(({ workspaceId, projectId }) =>
          this.api.getProject(workspaceId ?? "", projectId ?? "").pipe(
            map((project): PageState => ({ kind: "loaded", workspaceId: workspaceId ?? "", project })),
            catchError(() => of<PageState>({ kind: "error" })),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((next) => {
        this.state.set(next);
      });
  }

  protected error(control: AbstractControl): string | null {
    return visibleError(control);
  }

  /** Wechselt den Reiter über die URL, damit Zurück und Neuladen den Reiter behalten. */
  protected selectTab(tab: string): void {
    if (!isTabId(tab)) {
      return;
    }
    void this.router.navigate([], { relativeTo: this.route, queryParams: { tab }, queryParamsHandling: "merge" });
  }

  add(workspaceId: string, project: ProjectDetail): void {
    this.form.markAllAsTouched();
    if (this.form.invalid || this.adding()) {
      return;
    }
    const request = AddRepositoryRequest.safeParse(this.form.getRawValue());
    if (!request.success) {
      this.addError.set("Bitte die Angaben prüfen.");
      return;
    }
    this.adding.set(true);
    this.addError.set(null);
    this.api
      .addRepository(workspaceId, project.id, request.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (repository) => {
          this.adding.set(false);
          this.form.reset();
          this.update(workspaceId, project, [...project.repositories, repository].sort((a, b) => a.alias.localeCompare(b.alias)));
        },
        error: (error: unknown) => {
          this.adding.set(false);
          this.addError.set(apiErrorMessage(error, "Das Repository konnte nicht hinzugefügt werden."));
        },
      });
  }

  protected remove(workspaceId: string, repository: Repository): void {
    const current = this.state();
    if (current.kind !== "loaded") {
      return;
    }
    this.actionError.set(null);
    this.api
      .removeRepository(workspaceId, repository.projectId, repository.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.update(workspaceId, current.project, current.project.repositories.filter((r) => r.id !== repository.id));
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, "Das Repository konnte nicht entfernt werden."));
        },
      });
  }

  private update(workspaceId: string, project: ProjectDetail, repositories: readonly Repository[]): void {
    this.state.set({ kind: "loaded", workspaceId, project: { ...project, repositories: [...repositories] } });
  }
}
