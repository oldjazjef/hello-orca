import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router } from "@angular/router";
import { map } from "rxjs";
import { AuthState } from "../auth/auth-state";
import { t } from "../i18n/i18n";
import { PageHeader } from "../ui/page-header";
import { TabBar, type TabItem } from "../ui/tab-bar";
import { WorkspaceState } from "../workspace/workspace-state";
import type { KnowledgeBase } from "./knowledge-api";
import { type KnowledgeRights, NO_RIGHTS } from "./knowledge-labels";
import { KnowledgeDetail } from "./knowledge-detail";
import { KnowledgeExportDialog } from "./knowledge-export-dialog";
import { KnowledgeGraph } from "./knowledge-graph";
import { KnowledgeHealthView } from "./knowledge-health";
import { asOfOf, KnowledgeTimeBar } from "./knowledge-time-bar";
import { KnowledgeView } from "./knowledge-view";

/** The knowledge bases above the projects: the workspace's (`?scope=workspace`) and the instance's (`?scope=instance`). */
export type KnowledgePageScope = "workspace" | "instance";

export function knowledgePageScopeOf(scope: string | null): KnowledgePageScope {
  return scope === "instance" ? "instance" : "workspace";
}

/**
 * "Knowledge" in the workspace navigation: the workspace base and the instance base with the same list and detail as in
 * projects. Everyone reads; owners and admins write in the workspace base, instance admins in the instance base.
 */
@Component({
  selector: "orca-knowledge-page",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeader, TabBar, KnowledgeView, KnowledgeGraph, KnowledgeDetail, KnowledgeHealthView, KnowledgeTimeBar, KnowledgeExportDialog],
  host: { class: "page page--wide" },
  template: `
    <orca-page-header [heading]="t('knowledge.page.heading')" [description]="t('knowledge.page.description')">
      @if (canExport()) {
        <button actions type="button" class="btn btn-sm" (click)="exporting.set(true)" data-testid="knowledge-export">{{ t("external.export.button") }}</button>
      }
    </orca-page-header>
    <orca-tab-bar class="scopes" [tabs]="tabs()" [active]="'knowledge-' + scope()" [label]="t('knowledge.page.switchLabel')" (selected)="selectScope($event)" />
    <orca-tab-bar class="scopes" [tabs]="modes()" [active]="'knowledge-mode-' + mode()" [label]="t('knowledge.views.label')" (selected)="selectMode($event)" />
    <div [id]="'panel-knowledge-' + scope()" role="tabpanel" [attr.aria-labelledby]="'tab-knowledge-' + scope()" data-testid="knowledge-page">
      @if (mode() !== "health") {
        <orca-knowledge-time-bar class="time" [asOf]="asOf()" (changed)="selectDate($event)" />
      }
      @for (current of [viewBase()]; track scope() + (asOf() ?? "")) {
        @if (mode() === "health") {
          <orca-knowledge-health [base]="current" />
        } @else if (mode() === "graph") {
          <div class="split" [class.split--detail]="entryId() !== null">
            <orca-knowledge-graph [base]="current" [selectedId]="entryId()" (entrySelect)="selectEntry($event)" />
            @if (entryId(); as id) {
              <aside class="detail-col" data-testid="knowledge-detail-panel">
                <orca-knowledge-detail [base]="current" [rights]="viewRights()" [entryId]="id" (closed)="selectEntry(null)" (openEntry)="selectEntry($event)" />
              </aside>
            }
          </div>
        } @else {
        <orca-knowledge-view
          [base]="current"
          [rights]="viewRights()"
          [heading]="scope() === 'workspace' ? t('knowledge.page.workspace') : t('knowledge.page.instance')"
          [description]="scope() === 'workspace' ? t('knowledge.page.workspaceList') : t('knowledge.page.instanceList')"
          [note]="note()"
          [selectedId]="entryId()"
          (entrySelect)="selectEntry($event)"
        />
        }
      }
    </div>
    @if (exporting()) {
      <orca-knowledge-export-dialog [base]="base()" (closed)="exporting.set(false)" />
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 5);
      align-content: start;
    }
    .scopes {
      display: block;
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
  `,
})
export class KnowledgePage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthState);
  private readonly workspaceState = inject(WorkspaceState);

  protected readonly t = t;
  private readonly workspaceId = toSignal(this.route.paramMap.pipe(map((params) => params.get("workspaceId") ?? "")), { initialValue: this.route.snapshot.paramMap.get("workspaceId") ?? "" });
  private readonly params = toSignal(this.route.queryParamMap.pipe(map((query) => ({ scope: query.get("scope"), entry: query.get("entry"), view: query.get("view"), asOf: query.get("asOf") }))), {
    initialValue: { scope: this.route.snapshot.queryParamMap.get("scope"), entry: this.route.snapshot.queryParamMap.get("entry"), view: this.route.snapshot.queryParamMap.get("view"), asOf: this.route.snapshot.queryParamMap.get("asOf") },
  });
  protected readonly scope = computed(() => knowledgePageScopeOf(this.params().scope));
  protected readonly entryId = computed(() => this.params().entry);
  /** The instance base has no health score. */
  protected readonly mode = computed<"list" | "graph" | "health">(() => {
    const view = this.params().view;
    return view === "graph" ? "graph" : view === "health" && this.scope() === "workspace" ? "health" : "list";
  });
  protected readonly modes = computed<readonly TabItem[]>(() => [
    { id: "knowledge-mode-list", label: t("knowledge.views.list") },
    { id: "knowledge-mode-graph", label: t("knowledge.views.graph") },
    ...(this.scope() === "workspace" ? [{ id: "knowledge-mode-health", label: t("external.health.tab") }] : []),
  ]);
  protected readonly asOf = computed(() => asOfOf(this.params().asOf));
  protected readonly exporting = signal(false);
  protected readonly base = computed<KnowledgeBase>(() => (this.scope() === "instance" ? { kind: "instance" } : { kind: "workspace", workspaceId: this.workspaceId() }));
  protected readonly tabs = computed<readonly TabItem[]>(() => [
    { id: "knowledge-workspace", label: t("knowledge.page.workspace") },
    { id: "knowledge-instance", label: t("knowledge.page.instance") },
  ]);

  private readonly isManager = computed(() => {
    const role = this.workspaceState.workspaces().find((workspace) => workspace.id === this.workspaceId())?.role;
    return role === "owner" || role === "admin";
  });

  protected readonly rights = computed<KnowledgeRights>(() => {
    const write = this.scope() === "instance" ? this.auth.user()?.isInstanceAdmin === true : this.isManager();
    return { canCreate: write, canReview: write, canPromoteWorkspace: false, canPromoteInstance: false, userId: this.auth.user()?.id ?? null };
  });

  protected readonly viewBase = computed<KnowledgeBase>(() => {
    const date = this.asOf();
    return date === undefined ? this.base() : { ...this.base(), asOf: date };
  });
  protected readonly viewRights = computed<KnowledgeRights>(() => (this.asOf() === undefined ? this.rights() : NO_RIGHTS));
  /** Exports are for those who run the base: workspace owners and admins, or instance admins. */
  protected readonly canExport = computed(() => (this.scope() === "instance" ? this.auth.user()?.isInstanceAdmin === true : this.isManager()));

  protected readonly note = computed(() => {
    if (this.rights().canCreate) {
      return null;
    }
    return this.scope() === "instance" ? t("knowledge.page.readOnlyInstanceNote") : t("knowledge.page.readOnlyNote");
  });

  protected selectMode(id: string): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { view: id === "knowledge-mode-graph" ? "graph" : id === "knowledge-mode-health" ? "health" : null, entry: null }, queryParamsHandling: "merge" });
  }

  protected selectScope(id: string): void {
    const scope: KnowledgePageScope = id === "knowledge-instance" ? "instance" : "workspace";
    void this.router.navigate([], { relativeTo: this.route, queryParams: { scope: scope === "workspace" ? null : scope, entry: null }, queryParamsHandling: "merge" });
  }

  protected selectDate(date: string | undefined): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { asOf: date ?? null }, queryParamsHandling: "merge" });
  }

  protected selectEntry(id: string | null): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { entry: id }, queryParamsHandling: "merge" });
  }
}
