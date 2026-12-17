import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import type { WorkspaceDetail } from "@orca/protocol";
import { catchError, filter, map, of, switchMap, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { t } from "../i18n/i18n";
import { PageHeader } from "../ui/page-header";
import { TeamTemplatesSection } from "./team-templates-section";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspace: WorkspaceDetail };

/** Team templates of a workspace on a page of their own (FR-TEAM-01). Owners and admins manage; members see a hint. */
@Component({
  selector: "orca-team-templates-page",
  imports: [RouterLink, PageHeader, TeamTemplatesSection],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "page" },
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status" class="muted">{{ t("teams.templates.loading") }}</p>
      }
      @case ("error") {
        <div class="stack">
          <p role="alert" class="error">{{ t("workspace.page.notFound") }}</p>
          <a routerLink="/">{{ t("workspace.page.toStart") }}</a>
        </div>
      }
      @case ("loaded") {
        <orca-page-header [eyebrow]="current.workspace.name" [heading]="t('teams.templates.heading')" [description]="t('teams.templates.hint')" />
        @if (current.workspace.role === "member") {
          <p class="muted" data-testid="templates-managers-only">{{ t("teams.templates.onlyManagers") }}</p>
        } @else {
          <orca-team-templates [workspaceId]="current.workspace.id" />
        }
      }
    }
  `,
})
export class TeamTemplatesPage {
  protected readonly t = t;
  protected readonly state = signal<PageState>({ kind: "loading" });
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    this.route.paramMap
      .pipe(
        map((params) => params.get("workspaceId")),
        filter((id) => id !== null),
        tap(() => {
          this.state.set({ kind: "loading" });
        }),
        switchMap((id) =>
          this.api.getWorkspace(id).pipe(
            map((workspace): PageState => ({ kind: "loaded", workspace })),
            catchError(() => of<PageState>({ kind: "error" })),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((next) => {
        this.state.set(next);
      });
  }
}
