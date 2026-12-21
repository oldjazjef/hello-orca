import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, HostListener, inject, signal, untracked } from "@angular/core";
import { takeUntilDestroyed, toObservable, toSignal } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideArchive,
  lucideBookOpen,
  lucideCheck,
  lucideLanguages,
  lucideEllipsisVertical,
  lucideTrash2,
  lucideChevronsUpDown,
  lucideGitFork,
  lucideHash,
  lucideHouse,
  lucideBell,
  lucideKeyRound,
  lucideLogOut,
  lucideMenu,
  lucideMessageSquare,
  lucideMonitor,
  lucideMoon,
  lucidePanelRight,
  lucidePlug,
  lucidePlus,
  lucideServer,
  lucideShieldCheck,
  lucideSun,
  lucideUsers,
  lucideCpu,
  lucideLayoutTemplate,
} from "@ng-icons/lucide";
import type { ChatActivityState as ChatActivityKind, Host, ProjectChat } from "@orca/protocol";
import { EMPTY, filter, map, switchMap, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { AuthState } from "../auth/auth-state";
import { AttentionNotifier } from "../attention/attention-notifier";
import { AttentionSettingsDialog } from "../attention/attention-settings-dialog";
import { ChangePasswordDialog } from "../auth/change-password-dialog";
import { Avatar } from "../ui/avatar";
import { Dropdown } from "../ui/dropdown";
import { type Locale, LOCALE_NAMES, LOCALES, locale, setLocale, t } from "../i18n/i18n";
import { THEME_LABEL_KEYS, type ThemeMode, ThemeService } from "../ui/theme";
import { CreateProjectDialog } from "../workspace/create-project-dialog";
import { CreateWorkspaceDialog } from "../workspace/create-workspace-dialog";
import { ROLE_LABELS } from "../workspace/role-labels";
import { projectIdFromUrl, WorkspaceState, workspaceIdFromUrl } from "../workspace/workspace-state";
import { ProjectChats } from "../chat/project-chats";
import { ChatActivityStore, chatKey, projectActivity } from "../chat/chat-activity";
import { apiErrorMessage } from "../api/error-message";
import { Dialog } from "../ui/dialog";
import { ToastHost } from "../ui/toasts";
import { hostStatusLabel } from "../host/host-labels";
import { RunsPanel } from "./runs/runs-panel";
import { RunsState } from "./runs/runs-state";
import { UpdateNotice } from "../admin/update-notice";

const HOST_REFRESH_MS = 15_000;
const THEME_MODES: readonly ThemeMode[] = ["light", "dark", "system"];

/**
 * Frame for all signed-in pages: dark sidebar (workspace switcher, overview, projects, hosts, workspace, user menu)
 * and a header with the theme toggle. On narrow screens the sidebar is a drawer opened from the header.
 */
@Component({
  selector: "orca-app-shell",
  imports: [Dialog, ToastHost, RouterOutlet, RouterLink, RouterLinkActive, NgIcon, RunsPanel, Avatar, Dropdown, AttentionSettingsDialog, ChangePasswordDialog, CreateProjectDialog, CreateWorkspaceDialog],
  providers: [
    provideIcons({
      lucideArchive,
      lucideBookOpen,
      lucideCheck,
  lucideLanguages,
      lucideEllipsisVertical,
      lucideTrash2,
      lucideChevronsUpDown,
      lucideGitFork,
      lucideHash,
      lucideHouse,
      lucideBell,
      lucideKeyRound,
      lucideLogOut,
      lucideMenu,
      lucideMessageSquare,
      lucideMonitor,
      lucideMoon,
      lucidePanelRight,
      lucidePlug,
      lucidePlus,
      lucideServer,
      lucideShieldCheck,
      lucideSun,
      lucideUsers,
      lucideCpu,
      lucideLayoutTemplate,
    }),
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./app-shell.html",
  styleUrl: "./app-shell.css",
})
export class AppShell {
  private readonly router = inject(Router);
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly authState = inject(AuthState);
  protected readonly workspaceState = inject(WorkspaceState);
  protected readonly theme = inject(ThemeService);
  protected readonly projectChats = inject(ProjectChats);

  protected readonly themeModes = THEME_MODES;
  protected readonly themeLabelKeys = THEME_LABEL_KEYS;
  protected readonly t = t;
  protected readonly locale = locale;
  protected readonly locales = LOCALES;
  protected readonly localeNames = LOCALE_NAMES;
  protected readonly drawerOpen = signal(false);
  protected readonly runs = inject(RunsState);
  protected readonly updateNotice = inject(UpdateNotice);
  protected readonly createProjectOpen = signal(false);
  protected readonly createWorkspaceOpen = signal(false);
  protected readonly changePasswordOpen = signal(false);
  protected readonly attentionSettingsOpen = signal(false);

  /** Project and selected chat from the URL (`/w/…/p/<project>?chat=<chat>`), for the chats in the sidebar. */
  private readonly urlProject = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => this.projectPlaceOf(event.urlAfterRedirects)),
    ),
    { initialValue: this.projectPlaceOf(this.router.url) },
  );
  protected readonly activeProjectId = computed(() => this.urlProject().projectId);
  protected readonly activeChatId = computed(() => this.urlProject().chatId);
  protected readonly chatError = signal<string | null>(null);
  /** Chats of the open project are expanded; clicking the open project collapses and expands them. */
  protected readonly chatsOpen = signal(true);
  /** Chat whose deletion is awaiting confirmation. */
  protected readonly deleteTarget = signal<ProjectChat | null>(null);
  private readonly chatActivity = inject(ChatActivityStore);

  /** Workspace from the URL; outside a workspace (e.g. server status) the last one used. */
  private readonly urlWorkspaceId = toSignal(
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
      map((event) => workspaceIdFromUrl(event.urlAfterRedirects)),
    ),
    { initialValue: workspaceIdFromUrl(this.router.url) },
  );

  protected readonly workspace = computed(() => {
    const list = this.workspaceState.workspaces();
    const id = this.urlWorkspaceId();
    return list.find((entry) => entry.id === id) ?? (id === undefined ? this.workspaceState.startWorkspace() : undefined);
  });

  protected readonly projects = computed(() => {
    const context = this.workspaceState.context();
    return context.kind === "loaded" ? context.projects : [];
  });

  protected readonly hosts = computed(() => {
    const context = this.workspaceState.context();
    return context.kind === "loaded" ? context.hosts : [];
  });

  protected readonly user = this.authState.user;
  protected readonly roleLabel = computed(() => {
    const role = this.workspace()?.role;
    return role === undefined ? "" : ROLE_LABELS[role];
  });
  protected readonly themeIcon = computed(() => (this.theme.dark() ? "lucideSun" : "lucideMoon"));

  constructor() {
    // System notifications for new "waiting on you" (if switched on in the settings).
    inject(AttentionNotifier);
    effect(() => {
      const workspaceId = this.workspace()?.id;
      untracked(() => {
        this.chatActivity.watch(workspaceId);
      });
    });

    // The chats of the open project are listed in the sidebar below the project.
    effect(() => {
      const workspaceId = this.workspace()?.id;
      const projectId = this.activeProjectId();
      untracked(() => {
        this.projectChats.watch(workspaceId ?? "", workspaceId === undefined ? null : projectId);
      });
    });

    // The «Runs» sidebar follows all projects of the open workspace.
    effect(() => {
      const id = this.workspace()?.id;
      const context = this.workspaceState.context();
      const projects = this.projects();
      untracked(() => {
        if (id === undefined) {
          this.runs.stop();
        } else if (context.kind === "loaded" && context.workspaceId === id) {
          this.runs.watch(id, projects);
        }
      });
    });

    effect(() => {
      const id = this.workspace()?.id;
      if (id !== undefined) {
        this.workspaceState.loadContext(id);
        if (this.urlWorkspaceId() === id) {
          this.workspaceState.rememberWorkspace(id);
        }
      }
    });

    // Instance admins see in the sidebar when a newer hello-orca release exists.
    effect(() => {
      const admin = this.user()?.isInstanceAdmin === true;
      untracked(() => {
        if (admin) {
          this.updateNotice.watch();
        } else {
          this.updateNotice.stop();
        }
      });
    });

    // Keep the host status dots up to date.
    toObservable(computed(() => this.workspace()?.id))
      .pipe(
        switchMap((id) => (id === undefined ? EMPTY : timer(HOST_REFRESH_MS, HOST_REFRESH_MS).pipe(map(() => id)))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((id) => {
        this.workspaceState.refreshHosts(id);
      });

    // The drawer closes after every navigation.
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.drawerOpen.set(false);
        // On mobile «Runs» overlays the content: close it after navigation.
        if (!this.runs.docked()) {
          this.runs.setOpen(false);
        }
      });
  }

  protected toggleRuns(): void {
    this.drawerOpen.set(false);
    this.runs.toggle();
  }

  @HostListener("document:keydown.escape")
  protected closeDrawer(): void {
    this.drawerOpen.set(false);
    if (!this.runs.docked()) {
      this.runs.setOpen(false);
    }
  }

  protected hostDot(host: Host): string {
    if (host.status !== "online") {
      return "";
    }
    return host.activeRunners >= host.maxRunners ? "status-dot--busy" : "status-dot--online";
  }

  protected hostTitle(host: Host): string {
    return `${host.name}: ${hostStatusLabel(host)}`;
  }

  /** Status of a project (from all its chats) or of a chat: spinner or yellow dot. */
  protected projectActivityOf(projectId: string): ChatActivityKind | undefined {
    const state = projectActivity(this.chatActivity.activity(), projectId);
    // Proposed knowledge entries wait on the person like open approvals do.
    return state !== "attention" && this.chatActivity.knowledgeReview().has(projectId) ? "attention" : state;
  }

  protected chatActivityOf(projectId: string, chatId: string | null): ChatActivityKind | undefined {
    return this.chatActivity.byChat().get(chatKey(projectId, chatId));
  }

  protected activityLabel(state: ChatActivityKind): string {
    return state === "attention" ? t("shell.activity.attention") : t("shell.activity.working");
  }

  protected archiveChat(workspaceId: string, projectId: string, chatId: string): void {
    this.chatError.set(null);
    this.projectChats.archive(chatId)?.subscribe({
      next: () => {
        this.leaveChat(workspaceId, projectId, chatId);
      },
      error: () => {
        this.chatError.set(t("shell.deleteChat.archiveFailed"));
      },
    });
  }

  protected deleteChat(chat: ProjectChat): void {
    const workspaceId = this.workspace()?.id;
    this.chatError.set(null);
    this.projectChats.remove(chat.id)?.subscribe({
      next: () => {
        this.deleteTarget.set(null);
        if (workspaceId !== undefined) {
          this.leaveChat(workspaceId, chat.projectId, chat.id);
        }
      },
      error: (error: unknown) => {
        this.chatError.set(apiErrorMessage(error, t("shell.deleteChat.deleteFailed")));
      },
    });
  }

  /** If the archived or deleted chat was open, go to the main chat. */
  private leaveChat(workspaceId: string, projectId: string, chatId: string): void {
    if (this.activeChatId() === chatId) {
      void this.router.navigate(["/w", workspaceId, "p", projectId], { queryParams: { chat: null, job: null }, queryParamsHandling: "merge" });
    }
  }

  /** Creates a new chat in the project and opens it. */
  protected newChat(workspaceId: string, projectId: string): void {
    this.chatError.set(null);
    this.projectChats.create(workspaceId, projectId).subscribe({
      next: (chat) => {
        this.chatsOpen.set(true);
        void this.router.navigate(["/w", workspaceId, "p", projectId], { queryParams: { chat: chat.id } });
      },
      error: () => {
        this.chatError.set(t("shell.deleteChat.createFailed"));
      },
    });
  }

  private projectPlaceOf(url: string): { readonly projectId: string | null; readonly chatId: string | null } {
    const projectId = projectIdFromUrl(url) ?? null;
    return { projectId, chatId: projectId === null ? null : this.router.parseUrl(url).queryParamMap.get("chat") };
  }

  protected openCreateProject(): void {
    this.drawerOpen.set(false);
    this.createProjectOpen.set(true);
  }

  protected setLocale(code: Locale): void {
    setLocale(code);
  }

  protected setTheme(mode: ThemeMode): void {
    this.theme.set(mode);
  }

  protected logout(): void {
    this.endSession(this.api.logout());
  }

  protected logoutAll(): void {
    this.endSession(this.api.logoutAll());
  }

  private endSession(request: ReturnType<ApiClient["logout"]>): void {
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.authState.clear();
        void this.router.navigateByUrl("/login");
      },
      error: () => {
        // The interceptor handles 401; for other errors the page stays.
      },
    });
  }
}
