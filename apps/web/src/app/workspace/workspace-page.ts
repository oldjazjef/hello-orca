import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideHash, lucidePlus } from "@ng-icons/lucide";
import type { AttentionReason, Host, WorkspaceDetail } from "@orca/protocol";
import { catchError, filter, map, of, switchMap, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { AuthState } from "../auth/auth-state";
import { ChatActivityStore } from "../chat/chat-activity";
import { hostStatusLabel } from "../host/host-labels";
import { formatDate, t } from "../i18n/i18n";
import { EmptyState } from "../ui/empty-state";
import { PageHeader } from "../ui/page-header";
import { Pill, type PillVariant } from "../ui/pill";
import { CreateProjectDialog } from "./create-project-dialog";
import { ROLE_LABELS } from "./role-labels";
import { WorkspaceState } from "./workspace-state";

type DetailState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspace: WorkspaceDetail };

/** Greeting that depends on the time of day. */
export function greeting(hour: number): string {
  if (hour < 11) {
    return t("workspace.page.greetingMorning");
  }
  return hour < 17 ? t("workspace.page.greetingDay") : t("workspace.page.greetingEvening");
}

/** Overview of a workspace: key figures, projects (FR-PRJ-01) and hosts at a glance. */
@Component({
  selector: "orca-workspace-page",
  imports: [RouterLink, NgIcon, PageHeader, Pill, EmptyState, CreateProjectDialog],
  providers: [provideIcons({ lucideHash, lucidePlus })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "page page--wide" },
  templateUrl: "./workspace-page.html",
  styleUrl: "./workspace-page.css",
})
export class WorkspacePage {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly authState = inject(AuthState);
  protected readonly workspaceState = inject(WorkspaceState);
  protected readonly t = t;
  /** Per project: waiting on you (yellow) and/or running (spinner), as in the sidebar. */
  private readonly chatActivity = inject(ChatActivityStore);
  protected readonly projectStatus = this.chatActivity.byProject;
  /** Proposed knowledge entries waiting for a review, per project. */
  protected readonly knowledgeReview = this.chatActivity.knowledgeReview;

  protected readonly detail = signal<DetailState>({ kind: "loading" });
  protected readonly creating = signal(false);

  protected readonly context = this.workspaceState.context;
  protected readonly hostsOnline = computed(() => {
    const context = this.context();
    return context.kind === "loaded" ? context.hosts.filter((host) => host.status === "online").length : 0;
  });
  protected readonly runnerUsage = computed(() => {
    const context = this.context();
    const hosts = context.kind === "loaded" ? context.hosts : [];
    return {
      active: hosts.reduce((sum, host) => sum + host.activeRunners, 0),
      max: hosts.reduce((sum, host) => sum + host.maxRunners, 0),
    };
  });
  protected readonly greetingText = computed(() => {
    const name = this.authState.user()?.displayName.split(/\s+/)[0];
    return `${greeting(new Date().getHours())}${name === undefined ? "" : ", " + name}`;
  });

  constructor() {
    this.route.paramMap
      .pipe(
        map((params) => params.get("workspaceId")),
        filter((id) => id !== null),
        tap((id) => {
          this.detail.set({ kind: "loading" });
          this.workspaceState.loadContext(id, true);
        }),
        switchMap((id) =>
          this.api.getWorkspace(id).pipe(
            map((workspace): DetailState => ({ kind: "loaded", workspace })),
            catchError(() => of<DetailState>({ kind: "error" })),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((next) => {
        this.detail.set(next);
      });
  }

  protected roleLabel(role: WorkspaceDetail["role"]): string {
    return ROLE_LABELS[role];
  }

  protected hostLabel(host: Host): string {
    return hostStatusLabel(host);
  }

  protected hostVariant(host: Host): PillVariant {
    if (host.status === "online") {
      return host.activeRunners >= host.maxRunners ? "warning" : "success";
    }
    return host.status === "paused" ? "warning" : "neutral";
  }

  protected hostDot(host: Host): string {
    if (host.status !== "online") {
      return "";
    }
    return host.activeRunners >= host.maxRunners ? "status-dot--busy" : "status-dot--online";
  }

  protected percent(host: Host): string {
    return `${String(Math.min(100, Math.round((host.activeRunners / Math.max(host.maxRunners, 1)) * 100)))}%`;
  }

  /** «Waiting on you · Question, Approval». */
  protected attentionText(reasons: readonly AttentionReason[]): string {
    const labels = reasons.map((reason) => t(`workspace.page.statusReason.${reason}`));
    return `${t("workspace.page.statusAttention")} · ${labels.join(", ")}`;
  }

  protected formatDate(iso: string): string {
    return formatDate(iso);
  }
}
