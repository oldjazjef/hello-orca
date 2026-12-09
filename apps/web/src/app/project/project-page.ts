import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import type { ProjectDetail } from "@orca/protocol";
import { catchError, filter, map, of, switchMap, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { ProjectStream } from "../realtime/project-stream";
import { WorkspaceState } from "../workspace/workspace-state";
import { PROJECT_TABS, resolveLocation, visibleTabs } from "./project-location";
import { ProjectBody } from "./project-body";
import { ProjectHeader } from "./project-header";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "deleted"; readonly workspaceId: string; readonly name: string }
  | { readonly kind: "loaded"; readonly workspaceId: string; readonly project: ProjectDetail };

/**
 * Projektseite: Kopfleiste mit Reitern (Chat, Jobs, Einstellungen) und darunter der Inhalt. Reiter und Abschnitt
 * stehen in der URL (`?tab=…&section=…`), damit Neuladen und Zurück funktionieren; alte Werte (`teams`, `runner`,
 * `repositories`, `settings`) führen in den passenden Abschnitt der Einstellungen. Die Seite füllt den Inhaltsbereich:
 * sie selbst scrollt nicht, nur Nachrichtenliste, Tabellen und Einstellungen.
 */
@Component({
  selector: "orca-project-page",
  imports: [RouterLink, ProjectHeader, ProjectBody],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "project-page" },
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-inline-size: 0;
      block-size: calc(100dvh - var(--header-height));
      overflow: hidden;
    }
    .message {
      padding: calc(var(--spacing) * 6);
    }
  `,
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p class="message" role="status">Projekt wird geladen …</p>
      }
      @case ("error") {
        <div class="message stack">
          <p role="alert" class="error">Das Projekt wurde nicht gefunden oder konnte nicht geladen werden.</p>
          <a routerLink="/">Zur Startseite</a>
        </div>
      }
      @case ("deleted") {
        <div class="message stack" data-testid="project-deleted">
          <p role="alert">Das Projekt «{{ current.name }}» wurde gelöscht.</p>
          <a [routerLink]="['/w', current.workspaceId]">Zur Übersicht</a>
        </div>
      }
      @case ("loaded") {
        <orca-project-header
          [name]="current.project.name"
          [description]="current.project.description"
          [workspaceId]="current.workspaceId"
          [projectId]="current.project.id"
          [tabs]="tabs()"
          [boardAvailable]="boardAvailable()"
          [active]="location().tab"
          [boardOpen]="boardSide()"
          (selected)="selectTab($event)"
          (toggleBoard)="toggleBoardSide()"
        />
        <orca-project-body
          [workspaceId]="current.workspaceId"
          [project]="current.project"
          [location]="location()"
          [canAdmin]="canAdmin()"
          [boardSide]="boardSide()"
          (closeBoardSide)="toggleBoardSide()"
        />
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
  private readonly stream = inject(ProjectStream);

  protected readonly state = signal<PageState>({ kind: "loading" });
  /** Die eingeschalteten Plugins des Projekts (Harness); bestimmen die Reiter «Ablage» und «Board». */
  private readonly plugins = computed(() => {
    const current = this.state();
    return current.kind === "loaded" ? current.project.plugins : undefined;
  });
  protected readonly tabs = computed(() => visibleTabs(this.plugins() ?? ["scratchpad", "board"]));
  protected readonly boardAvailable = computed(() => this.plugins()?.includes("board") ?? true);
  private readonly params = toSignal(
    this.route.queryParamMap.pipe(map((query) => ({ tab: query.get("tab"), section: query.get("section"), board: query.get("board") }))),
    { initialValue: { tab: null, section: null, board: null } },
  );

  /** Merge und Koordinator sehen Owner und Admins; ist die Rolle nicht bekannt, zeigt die Seite sie und der Server prüft. */
  protected readonly canAdmin = computed(() => {
    const current = this.state();
    if (current.kind !== "loaded") {
      return true;
    }
    const role = this.workspaceState.workspaces().find((workspace) => workspace.id === current.workspaceId)?.role;
    return role === undefined || role === "owner" || role === "admin";
  });

  /** Reiter und Abschnitt aus der URL (alte Werte abgebildet, Unbekanntes auf den Standard). */
  protected readonly location = computed(() => resolveLocation(this.params().tab, this.params().section, this.canAdmin(), this.plugins()));

  /** Board als Seitenbereich neben dem Chat (`?board=side`). */
  protected readonly boardSide = computed(() => this.params().board === "side" && this.location().tab === "chat" && this.boardAvailable());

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

    // Hat jemand anderes das Projekt gelöscht, zeigt die Seite das statt veralteter Inhalte.
    this.stream.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((event) => {
      const current = this.state();
      if (event.type === "projectDeleted" && current.kind === "loaded" && current.project.id === event.projectId) {
        this.workspaceState.removeProject(current.workspaceId, event.projectId);
        this.state.set({ kind: "deleted", workspaceId: current.workspaceId, name: current.project.name });
      }
    });
  }

  protected toggleBoardSide(): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { board: this.boardSide() ? null : "side" }, queryParamsHandling: "merge" });
  }

  /** Wechselt den Reiter über die URL, damit Zurück und Neuladen den Reiter behalten. */
  protected selectTab(tab: string): void {
    const target = PROJECT_TABS.find((candidate) => candidate.id === tab);
    if (target === undefined) {
      return;
    }
    const id = target.id;
    const queryParams = id === "settings" ? { tab: id, section: resolveLocation("settings", this.params().section ?? "teams", this.canAdmin()).section } : { tab: id };
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: "merge" });
  }
}
