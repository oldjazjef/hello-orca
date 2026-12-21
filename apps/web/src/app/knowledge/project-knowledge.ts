import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router } from "@angular/router";
import type { KnowledgeSettings } from "@orca/protocol";
import { debounceTime, filter, map } from "rxjs";
import { AuthState } from "../auth/auth-state";
import { ProjectStream } from "../realtime/project-stream";
import { t } from "../i18n/i18n";
import { TabBar, type TabItem } from "../ui/tab-bar";
import { WorkspaceState } from "../workspace/workspace-state";
import { KnowledgeApi, type KnowledgeBase } from "./knowledge-api";
import type { KnowledgeRights } from "./knowledge-labels";
import { KnowledgeReview } from "./knowledge-review";
import { KnowledgeSources } from "./knowledge-sources";
import { KnowledgeView } from "./knowledge-view";

/** Sub-views of the knowledge tab; they appear in the URL as `?view=review` and `?view=sources`. */
export type KnowledgeViewId = "list" | "review" | "sources";

/** Resolves `?view=` of the knowledge tab; anything unknown is the list. */
export function knowledgeViewOf(view: string | null): KnowledgeViewId {
  return view === "review" || view === "sources" ? view : "list";
}

/**
 * The "Knowledge" tab of a project: entries, review (with the count of waiting proposals) and sources. The sub-view and
 * the open entry are in the URL (`?view=…&entry=…`).
 */
@Component({
  selector: "orca-project-knowledge",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabBar, KnowledgeView, KnowledgeReview, KnowledgeSources],
  template: `
    <orca-tab-bar class="views" [tabs]="tabs()" [active]="'knowledge-' + view()" [label]="t('knowledge.views.label')" (selected)="selectView($event)" />
    <div class="content" [id]="'panel-knowledge-' + view()" role="tabpanel" [attr.aria-labelledby]="'tab-knowledge-' + view()">
      @switch (view()) {
        @case ("review") {
          <orca-knowledge-review [base]="base()" [rights]="rights()" (changed)="refreshCount()" />
        }
        @case ("sources") {
          <orca-knowledge-sources
            [workspaceId]="workspaceId()"
            [projectId]="projectId()"
            [lastScan]="settings()?.lastScan ?? null"
            [canScan]="isManager()"
            (scanned)="loadSettings()"
          />
        }
        @default {
          <orca-knowledge-view [base]="base()" [rights]="rights()" [selectedId]="entryId()" (entrySelect)="selectEntry($event)" (changed)="refreshCount()" />
        }
      }
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-block-size: 0;
    }
    .views {
      display: block;
      flex: none;
      margin-block-end: calc(var(--spacing) * 5);
    }
    .content {
      flex: 1;
      min-block-size: 0;
      overflow-y: auto;
      padding-block-end: calc(var(--spacing) * 6);
    }
  `,
})
export class ProjectKnowledge implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly auth = inject(AuthState);
  private readonly workspaceState = inject(WorkspaceState);
  private readonly stream = inject(ProjectStream);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  protected readonly t = t;
  protected readonly settings = signal<KnowledgeSettings | undefined>(undefined);
  private readonly params = toSignal(this.route.queryParamMap.pipe(map((query) => ({ view: query.get("view"), entry: query.get("entry") }))), {
    initialValue: { view: this.route.snapshot.queryParamMap.get("view"), entry: this.route.snapshot.queryParamMap.get("entry") },
  });
  protected readonly view = computed(() => knowledgeViewOf(this.params().view));
  protected readonly entryId = computed(() => this.params().entry);
  protected readonly base = computed<KnowledgeBase>(() => ({ kind: "project", workspaceId: this.workspaceId(), projectId: this.projectId() }));

  /** Owners and admins; while the workspace list is still loading, the server decides. */
  protected readonly isManager = computed(() => {
    const role = this.workspaceState.workspaces().find((workspace) => workspace.id === this.workspaceId())?.role;
    return role === "owner" || role === "admin";
  });

  protected readonly rights = computed<KnowledgeRights>(() => {
    const settings = this.settings();
    const user = this.auth.user();
    const manager = this.isManager();
    return {
      canCreate: true,
      canReview: manager || settings?.reviewers === "members",
      canPromoteWorkspace: manager,
      canPromoteInstance: user?.isInstanceAdmin === true,
      userId: user?.id ?? null,
    };
  });

  /** Proposals waiting for a review (the badge on the sub-tab). */
  protected readonly count = signal(0);

  protected readonly tabs = computed<readonly TabItem[]>(() => [
    { id: "knowledge-list", label: t("knowledge.views.list") },
    { id: "knowledge-review", label: t("knowledge.views.review"), count: this.count() },
    { id: "knowledge-sources", label: t("knowledge.views.sources") },
  ]);

  ngOnInit(): void {
    this.loadSettings();
    this.refreshCount();
    this.stream.events
      .pipe(
        filter((event) => event.type === "knowledgeChanged" && event.projectId === this.projectId()),
        debounceTime(400),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.refreshCount();
        this.loadSettings();
      });
  }

  protected loadSettings(): void {
    this.api
      .getSettings(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.settings.set(settings);
        },
        error: () => {
          // Without the settings only the default rights apply; the server checks every action anyway.
        },
      });
  }

  /** The count of the sub-tab comes from the project itself (also when the setting hides it from "waiting on you"). */
  protected refreshCount(): void {
    this.api
      .reviewCount(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.count.set(response.count);
        },
        error: () => {
          // Keep the last known count.
        },
      });
  }

  protected selectView(id: string): void {
    const view: KnowledgeViewId = id === "knowledge-review" ? "review" : id === "knowledge-sources" ? "sources" : "list";
    void this.router.navigate([], { relativeTo: this.route, queryParams: { view: view === "list" ? null : view, entry: null }, queryParamsHandling: "merge" });
  }

  protected selectEntry(id: string | null): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { entry: id }, queryParamsHandling: "merge" });
  }
}
