import { ChangeDetectionStrategy, Component, computed, inject } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router } from "@angular/router";
import { map } from "rxjs";
import { AuthState } from "../auth/auth-state";
import { t } from "../i18n/i18n";
import { PageHeader } from "../ui/page-header";
import { TabBar, type TabItem } from "../ui/tab-bar";
import { WorkspaceState } from "../workspace/workspace-state";
import type { KnowledgeBase } from "./knowledge-api";
import type { KnowledgeRights } from "./knowledge-labels";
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
  imports: [PageHeader, TabBar, KnowledgeView],
  host: { class: "page page--wide" },
  template: `
    <orca-page-header [heading]="t('knowledge.page.heading')" [description]="t('knowledge.page.description')" />
    <orca-tab-bar class="scopes" [tabs]="tabs()" [active]="'knowledge-' + scope()" [label]="t('knowledge.page.switchLabel')" (selected)="selectScope($event)" />
    <div [id]="'panel-knowledge-' + scope()" role="tabpanel" [attr.aria-labelledby]="'tab-knowledge-' + scope()" data-testid="knowledge-page">
      @for (current of [base()]; track scope()) {
        <orca-knowledge-view
          [base]="current"
          [rights]="rights()"
          [heading]="scope() === 'workspace' ? t('knowledge.page.workspace') : t('knowledge.page.instance')"
          [description]="scope() === 'workspace' ? t('knowledge.page.workspaceList') : t('knowledge.page.instanceList')"
          [note]="note()"
          [selectedId]="entryId()"
          (entrySelect)="selectEntry($event)"
        />
      }
    </div>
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
  `,
})
export class KnowledgePage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthState);
  private readonly workspaceState = inject(WorkspaceState);

  protected readonly t = t;
  private readonly workspaceId = toSignal(this.route.paramMap.pipe(map((params) => params.get("workspaceId") ?? "")), { initialValue: this.route.snapshot.paramMap.get("workspaceId") ?? "" });
  private readonly params = toSignal(this.route.queryParamMap.pipe(map((query) => ({ scope: query.get("scope"), entry: query.get("entry") }))), {
    initialValue: { scope: this.route.snapshot.queryParamMap.get("scope"), entry: this.route.snapshot.queryParamMap.get("entry") },
  });
  protected readonly scope = computed(() => knowledgePageScopeOf(this.params().scope));
  protected readonly entryId = computed(() => this.params().entry);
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

  protected readonly note = computed(() => {
    if (this.rights().canCreate) {
      return null;
    }
    return this.scope() === "instance" ? t("knowledge.page.readOnlyInstanceNote") : t("knowledge.page.readOnlyNote");
  });

  protected selectScope(id: string): void {
    const scope: KnowledgePageScope = id === "knowledge-instance" ? "instance" : "workspace";
    void this.router.navigate([], { relativeTo: this.route, queryParams: { scope: scope === "workspace" ? null : scope, entry: null }, queryParamsHandling: "merge" });
  }

  protected selectEntry(id: string | null): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { entry: id }, queryParamsHandling: "merge" });
  }
}
