import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import type { Project, ProjectDetail } from "@orca/protocol";
import { catchError, filter, map, of, switchMap, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { t } from "../i18n/i18n";
import { ChatActivityStore } from "../chat/chat-activity";
import { ProjectStream } from "../realtime/project-stream";
import { WorkspaceState } from "../workspace/workspace-state";
import { projectTabs, resolveLocation, visibleTabs } from "./project-location";
import { ProjectBody } from "./project-body";
import { ProjectHeader } from "./project-header";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "deleted"; readonly workspaceId: string; readonly name: string }
  | { readonly kind: "loaded"; readonly workspaceId: string; readonly project: ProjectDetail };

/**
 * Project page: header bar with tabs (chat, jobs, settings) and the content below. Tab and section are in the URL
 * (`?tab=…&section=…`) so reload and back keep working; old values (`teams`, `runner`, `repositories`, `settings`)
 * lead to the matching settings section. The page fills the content area: it does not scroll itself, only the
 * message list, tables and settings do.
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
        <p class="message" role="status">{{ t("project.page.loading") }}</p>
      }
      @case ("error") {
        <div class="message stack">
          <p role="alert" class="error">{{ t("project.page.notFound") }}</p>
          <a routerLink="/">{{ t("project.page.home") }}</a>
        </div>
      }
      @case ("deleted") {
        <div class="message stack" data-testid="project-deleted">
          <p role="alert">{{ t("project.page.deleted", { name: current.name }) }}</p>
          <a [routerLink]="['/w', current.workspaceId]">{{ t("project.page.overview") }}</a>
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
          (projectChanged)="applyProject($event)"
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
  private readonly chatActivity = inject(ChatActivityStore);

  protected readonly t = t;
  protected readonly state = signal<PageState>({ kind: "loading" });
  /** The project's enabled plugins (harness); they decide the "Files" and "Board" tabs. */
  private readonly plugins = computed(() => {
    const current = this.state();
    return current.kind === "loaded" ? current.project.plugins : undefined;
  });
  /** Proposed knowledge entries of this project that wait on the person (badge on the "Knowledge" tab). */
  private readonly knowledgeWaiting = computed(() => {
    const current = this.state();
    return current.kind === "loaded" ? (this.chatActivity.knowledgeReview().get(current.project.id) ?? 0) : 0;
  });
  protected readonly tabs = computed(() =>
    visibleTabs(this.plugins() ?? ["scratchpad", "board"]).map((tab) => (tab.id === "knowledge" ? { ...tab, count: this.knowledgeWaiting() } : tab)),
  );
  protected readonly boardAvailable = computed(() => this.plugins()?.includes("board") ?? true);
  private readonly params = toSignal(
    this.route.queryParamMap.pipe(map((query) => ({ tab: query.get("tab"), section: query.get("section"), board: query.get("board") }))),
    { initialValue: { tab: null, section: null, board: null } },
  );

  /** Owners and admins see merge and coordinator; if the role is unknown the page shows them and the server checks. */
  protected readonly canAdmin = computed(() => {
    const current = this.state();
    if (current.kind !== "loaded") {
      return true;
    }
    const role = this.workspaceState.workspaces().find((workspace) => workspace.id === current.workspaceId)?.role;
    return role === undefined || role === "owner" || role === "admin";
  });

  /** Tab and section from the URL (old values mapped, unknown ones fall back to the default). */
  protected readonly location = computed(() => resolveLocation(this.params().tab, this.params().section, this.canAdmin(), this.plugins()));

  /** Board as a side panel next to the chat (`?board=side`). */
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

    // If someone else deleted the project, the page shows that instead of stale content.
    this.stream.events.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((event) => {
      const current = this.state();
      if (event.type === "projectDeleted" && current.kind === "loaded" && current.project.id === event.projectId) {
        this.workspaceState.removeProject(current.workspaceId, event.projectId);
        this.state.set({ kind: "deleted", workspaceId: current.workspaceId, name: current.project.name });
      }
    });
  }

  /** Shows a saved name and description at once in the header and the sidebar. */
  protected applyProject(project: Project): void {
    this.state.update((current) => (current.kind === "loaded" && current.project.id === project.id ? { ...current, project: { ...current.project, ...project } } : current));
    this.workspaceState.updateProject(project);
  }

  protected toggleBoardSide(): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { board: this.boardSide() ? null : "side" }, queryParamsHandling: "merge" });
  }

  /** Switches the tab through the URL so back and reload keep the tab. */
  protected selectTab(tab: string): void {
    const target = projectTabs().find((candidate) => candidate.id === tab);
    if (target === undefined) {
      return;
    }
    const id = target.id;
    const queryParams =
      id === "settings"
        ? { tab: id, section: resolveLocation("settings", this.params().section ?? "teams", this.canAdmin()).section }
        : id === "knowledge"
          ? { tab: id, view: null, entry: null }
          : { tab: id };
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: "merge" });
  }
}
