import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import type { KnowledgeBriefingJobResponse, KnowledgeSettings } from "@orca/protocol";
import { debounceTime, filter, map } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { ProjectStream } from "../realtime/project-stream";
import { t } from "../i18n/i18n";
import { TabBar, type TabItem } from "../ui/tab-bar";
import { WorkspaceState } from "../workspace/workspace-state";
import { KnowledgeApi, type KnowledgeBase } from "./knowledge-api";
import { type KnowledgeRights, NO_RIGHTS } from "./knowledge-labels";
import { KnowledgeCoverage } from "./knowledge-coverage";
import { KnowledgeDetail } from "./knowledge-detail";
import { KnowledgeGraph } from "./knowledge-graph";
import { KnowledgeExportDialog } from "./knowledge-export-dialog";
import { KnowledgeHealthView } from "./knowledge-health";
import { KnowledgeReview } from "./knowledge-review";
import { KnowledgeSources, type SourcesNav } from "./knowledge-sources";
import { KnowledgeStarterDialog } from "./knowledge-starter-dialog";
import { asOfOf, KnowledgeTimeBar } from "./knowledge-time-bar";
import { KnowledgeView } from "./knowledge-view";

/** Sub-views of the knowledge tab; they appear in the URL as `?view=graph`, `?view=coverage`, `?view=review`, `?view=health` and `?view=sources`. */
export type KnowledgeViewId = "list" | "graph" | "coverage" | "review" | "sources" | "health";

/** Resolves `?view=` of the knowledge tab; anything unknown is the list. */
export function knowledgeViewOf(view: string | null): KnowledgeViewId {
  return view === "graph" || view === "coverage" || view === "review" || view === "sources" || view === "health" ? view : "list";
}

function viewOfTab(id: string): KnowledgeViewId {
  switch (id) {
    case "knowledge-graph":
      return "graph";
    case "knowledge-coverage":
      return "coverage";
    case "knowledge-review":
      return "review";
    case "knowledge-sources":
      return "sources";
    case "knowledge-health":
      return "health";
    default:
      return "list";
  }
}

/**
 * The "Knowledge" tab of a project: entries, review (with the count of waiting proposals) and sources. The sub-view and
 * the open entry are in the URL (`?view=…&entry=…`).
 */
@Component({
  selector: "orca-project-knowledge",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, TabBar, KnowledgeView, KnowledgeGraph, KnowledgeCoverage, KnowledgeDetail, KnowledgeReview, KnowledgeSources, KnowledgeStarterDialog, KnowledgeTimeBar, KnowledgeHealthView, KnowledgeExportDialog],
  template: `
    <div class="bar">
      <orca-tab-bar class="views" [tabs]="tabs()" [active]="'knowledge-' + view()" [label]="t('knowledge.views.label')" (selected)="selectView($event)" />
      <div class="bar-actions">
        @if (empty() && isManager()) {
          <button type="button" class="btn btn-sm" (click)="starting.set(true)" data-testid="knowledge-starter-open">{{ t("knowledge.starter.button") }}</button>
        }
        <button type="button" class="btn btn-sm" [disabled]="briefing()" [attr.title]="t('knowledge.briefing.title')" (click)="startBriefing()" data-testid="knowledge-briefing">{{ t("knowledge.briefing.button") }}</button>
        @if (isManager()) {
          <button type="button" class="btn btn-sm" (click)="exporting.set(true)" data-testid="knowledge-export">{{ t("external.export.button") }}</button>
        }
      </div>
    </div>
    @if (briefingJob(); as job) {
      <p class="notice" role="status" data-testid="knowledge-briefing-started">
        {{ t("knowledge.briefing.started", { number: job.jobNumber }) }}
        <a [routerLink]="['/w', workspaceId(), 'p', projectId()]" [queryParams]="{ tab: 'chat', job: job.jobId, view: null, entry: null }" queryParamsHandling="merge">{{ t("knowledge.briefing.openJob", { number: job.jobNumber }) }}</a>
      </p>
    }
    @if (briefingError(); as message) {
      <p class="field-error" role="alert" data-testid="knowledge-briefing-error">{{ message }}</p>
    }
    <div class="content" [id]="'panel-knowledge-' + view()" role="tabpanel" [attr.aria-labelledby]="'tab-knowledge-' + view()">
      @if (view() === "list" || view() === "graph") {
        <orca-knowledge-time-bar [asOf]="asOf()" (changed)="selectDate($event)" />
      }
      @switch (view()) {
        @case ("health") {
          <orca-knowledge-health [base]="base()" />
        }
        @case ("review") {
          <orca-knowledge-review [base]="base()" [rights]="rights()" (changed)="refreshCount()" (openEntry)="openEntryInList($event)" />
        }
        @case ("graph") {
          <div class="split" [class.split--detail]="entryId() !== null">
            @for (current of [viewBase()]; track asOf()) {
              <orca-knowledge-graph [base]="current" [selectedId]="entryId()" (entrySelect)="selectEntry($event)" />
              @if (entryId(); as id) {
                <aside class="detail-col" data-testid="knowledge-detail-panel">
                  <orca-knowledge-detail [base]="current" [rights]="viewRights()" [entryId]="id" (changed)="refreshCount()" (closed)="selectEntry(null)" (openEntry)="selectEntry($event)" />
                </aside>
              }
            }
          </div>
        }
        @case ("coverage") {
          <div class="split" [class.split--detail]="entryId() !== null">
            <orca-knowledge-coverage [workspaceId]="workspaceId()" [projectId]="projectId()" (entrySelect)="selectEntry($event)" />
            @if (entryId(); as id) {
              <aside class="detail-col" data-testid="knowledge-detail-panel">
                <orca-knowledge-detail [base]="base()" [rights]="rights()" [entryId]="id" (changed)="refreshCount()" (closed)="selectEntry(null)" (openEntry)="selectEntry($event)" />
              </aside>
            }
          </div>
        }
        @case ("sources") {
          <orca-knowledge-sources
            [workspaceId]="workspaceId()"
            [projectId]="projectId()"
            [lastScan]="settings()?.lastScan ?? null"
            [canScan]="isManager()"
            [nav]="sourcesNav()"
            (scanned)="loadSettings()"
            (navChange)="navigateSources($event)"
            (entrySelect)="openEntryInList($event)"
            (maintenanceChanged)="refreshCount()"
          />
        }
        @default {
          @for (current of [viewBase()]; track asOf()) {
            <orca-knowledge-view [base]="current" [rights]="viewRights()" [selectedId]="entryId()" [startFlagged]="flagged()" (entrySelect)="selectEntry($event)" (changed)="refreshCount()" />
          }
        }
      }
    </div>
    @if (exporting()) {
      <orca-knowledge-export-dialog [base]="base()" (closed)="exporting.set(false)" />
    }
    @if (starting()) {
      <orca-knowledge-starter-dialog [workspaceId]="workspaceId()" [projectId]="projectId()" (closed)="starting.set(false)" (added)="onStarterAdded()" />
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-block-size: 0;
    }
    .bar {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: calc(var(--spacing) * 3);
      flex: none;
      margin-block-end: calc(var(--spacing) * 5);
    }
    .views {
      display: block;
      flex: 1 1 auto;
      min-inline-size: 0;
    }
    .bar-actions {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
    .notice {
      margin: 0 0 calc(var(--spacing) * 4);
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--card-radius);
      background: var(--info-bg);
      color: var(--info-fg);
      font-size: var(--text-sm);
    }
    .split {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: calc(var(--spacing) * 6);
      align-items: start;
    }
    .split--detail {
      grid-template-columns: minmax(0, 1fr) minmax(0, 30rem);
    }
    .detail-col {
      position: sticky;
      inset-block-start: 0;
      max-block-size: calc(100dvh - var(--header-height) - 8rem);
      overflow-y: auto;
      padding: calc(var(--spacing) * 4) calc(var(--spacing) * 5);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-xs);
    }
    @media (max-width: 64rem) {
      .split--detail {
        grid-template-columns: minmax(0, 1fr);
      }
      .detail-col {
        position: fixed;
        inset: 0;
        z-index: 40;
        max-block-size: none;
        border-radius: 0;
      }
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
  private readonly params = toSignal(
    this.route.queryParamMap.pipe(
      map((query) => ({ view: query.get("view"), entry: query.get("entry"), source: query.get("source"), docs: query.get("docs"), doc: query.get("doc"), flagged: query.get("flagged"), asOf: query.get("asOf") })),
    ),
    {
      initialValue: {
        view: this.route.snapshot.queryParamMap.get("view"),
        entry: this.route.snapshot.queryParamMap.get("entry"),
        source: this.route.snapshot.queryParamMap.get("source"),
        docs: this.route.snapshot.queryParamMap.get("docs"),
        doc: this.route.snapshot.queryParamMap.get("doc"),
        flagged: this.route.snapshot.queryParamMap.get("flagged"),
        asOf: this.route.snapshot.queryParamMap.get("asOf"),
      },
    },
  );
  protected readonly view = computed(() => knowledgeViewOf(this.params().view));
  protected readonly entryId = computed(() => this.params().entry);
  protected readonly flagged = computed(() => this.params().flagged === "1");
  protected readonly sourcesNav = computed<SourcesNav>(() => ({ source: this.params().source, docs: this.params().docs === "1", doc: this.params().doc }));
  protected readonly base = computed<KnowledgeBase>(() => ({ kind: "project", workspaceId: this.workspaceId(), projectId: this.projectId() }));

  /** Time travel (`?asOf=`): only the list, the graph and their detail panel look at the past. */
  protected readonly asOf = computed(() => asOfOf(this.params().asOf));
  protected readonly viewBase = computed<KnowledgeBase>(() => {
    const date = this.asOf();
    return date === undefined ? this.base() : { ...this.base(), asOf: date };
  });
  protected readonly viewRights = computed<KnowledgeRights>(() => (this.asOf() === undefined ? this.rights() : NO_RIGHTS));
  protected readonly exporting = signal(false);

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
  /** The project has no knowledge of its own yet: offers the starter. */
  protected readonly empty = signal(false);
  protected readonly starting = signal(false);
  protected readonly briefing = signal(false);
  protected readonly briefingJob = signal<KnowledgeBriefingJobResponse | null>(null);
  protected readonly briefingError = signal<string | null>(null);

  protected readonly tabs = computed<readonly TabItem[]>(() => [
    { id: "knowledge-list", label: t("knowledge.views.list") },
    { id: "knowledge-graph", label: t("knowledge.views.graph") },
    { id: "knowledge-coverage", label: t("knowledge.views.coverage") },
    { id: "knowledge-review", label: t("knowledge.views.review"), count: this.count() },
    { id: "knowledge-health", label: t("external.health.tab") },
    { id: "knowledge-sources", label: t("knowledge.views.sources") },
  ]);

  ngOnInit(): void {
    this.loadSettings();
    this.refreshCount();
    this.checkEmpty();
    this.stream.events
      .pipe(
        filter((event) => event.type === "knowledgeChanged" && event.projectId === this.projectId()),
        debounceTime(400),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.refreshCount();
        this.loadSettings();
        this.checkEmpty();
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

  private checkEmpty(): void {
    this.api
      .list(this.base(), { scope: "own", limit: 1, offset: 0 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.empty.set(response.total === 0);
        },
        error: () => {
          // Without the count the starter button stays hidden.
        },
      });
  }

  protected onStarterAdded(): void {
    this.checkEmpty();
    this.refreshCount();
  }

  protected startBriefing(): void {
    if (this.briefing()) {
      return;
    }
    this.briefing.set(true);
    this.briefingError.set(null);
    this.api
      .briefing(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (job) => {
          this.briefing.set(false);
          this.briefingJob.set(job);
        },
        error: (error: unknown) => {
          this.briefing.set(false);
          this.briefingError.set(apiErrorMessage(error, t("knowledge.briefing.failed")));
        },
      });
  }

  protected selectView(id: string): void {
    const view = viewOfTab(id);
    void this.router.navigate([], { relativeTo: this.route, queryParams: { view: view === "list" ? null : view, entry: null, source: null, docs: null, doc: null, flagged: null }, queryParamsHandling: "merge" });
  }

  /** The sources view moves: the open source, the documents view and the open document are in the URL. */
  protected navigateSources(change: Partial<SourcesNav>): void {
    const queryParams: Record<string, string | null> = {};
    if (change.source !== undefined) {
      queryParams["source"] = change.source;
    }
    if (change.docs !== undefined) {
      queryParams["docs"] = change.docs ? "1" : null;
    }
    if (change.doc !== undefined) {
      queryParams["doc"] = change.doc;
    }
    void this.router.navigate([], { relativeTo: this.route, queryParams, queryParamsHandling: "merge" });
  }

  /** An entry named in the sources view (from a document) opens in the list. */
  protected openEntryInList(id: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { view: null, entry: id, source: null, docs: null, doc: null }, queryParamsHandling: "merge" });
  }

  protected selectDate(date: string | undefined): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { asOf: date ?? null }, queryParamsHandling: "merge" });
  }

  protected selectEntry(id: string | null): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { entry: id }, queryParamsHandling: "merge" });
  }
}
