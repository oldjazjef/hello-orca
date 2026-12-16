import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, HostListener, inject, signal, untracked } from "@angular/core";
import { takeUntilDestroyed, toObservable, toSignal } from "@angular/core/rxjs-interop";
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import {
  lucideArchive,
  lucideCheck,
  lucideLanguages,
  lucideEllipsisVertical,
  lucideLoaderCircle,
  lucideTrash2,
  lucideChevronsUpDown,
  lucideGitFork,
  lucideHash,
  lucideHouse,
  lucideKeyRound,
  lucideLogOut,
  lucideMenu,
  lucideMessageSquare,
  lucideMonitor,
  lucideMoon,
  lucidePanelRight,
  lucidePlus,
  lucideServer,
  lucideShieldCheck,
  lucideSun,
  lucideUsers,
} from "@ng-icons/lucide";
import type { ChatActivityState as ChatActivityKind, Host, ProjectChat } from "@orca/protocol";
import { EMPTY, filter, map, switchMap, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { AuthState } from "../auth/auth-state";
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
import { hostStatusLabel } from "../host/host-labels";
import { RunsPanel } from "./runs/runs-panel";
import { RunsState } from "./runs/runs-state";

const HOST_REFRESH_MS = 15_000;
const THEME_MODES: readonly ThemeMode[] = ["light", "dark", "system"];

/**
 * Rahmen für alle angemeldeten Seiten: dunkle Seitenleiste (Workspace-Wechsler, Übersicht, Projekte, Hosts,
 * Workspace, Benutzermenü) und Kopfzeile mit Theme-Schalter. Auf schmalen Bildschirmen ist die Seitenleiste ein
 * Schubfach, das die Kopfzeile öffnet.
 */
@Component({
  selector: "orca-app-shell",
  imports: [Dialog, RouterOutlet, RouterLink, RouterLinkActive, NgIcon, RunsPanel, Avatar, Dropdown, ChangePasswordDialog, CreateProjectDialog, CreateWorkspaceDialog],
  providers: [
    provideIcons({
      lucideArchive,
      lucideCheck,
  lucideLanguages,
      lucideEllipsisVertical,
      lucideLoaderCircle,
      lucideTrash2,
      lucideChevronsUpDown,
      lucideGitFork,
      lucideHash,
      lucideHouse,
      lucideKeyRound,
      lucideLogOut,
      lucideMenu,
      lucideMessageSquare,
      lucideMonitor,
      lucideMoon,
      lucidePanelRight,
      lucidePlus,
      lucideServer,
      lucideShieldCheck,
      lucideSun,
      lucideUsers,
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
  protected readonly createProjectOpen = signal(false);
  protected readonly createWorkspaceOpen = signal(false);
  protected readonly changePasswordOpen = signal(false);

  /** Projekt und gewählter Chat aus der URL (`/w/…/p/<Projekt>?chat=<Chat>`), für die Chats in der Seitenleiste. */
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
  /** Chats des offenen Projekts aufgeklappt; ein Klick auf das offene Projekt klappt sie zu und wieder auf. */
  protected readonly chatsOpen = signal(true);
  /** Chat, dessen Löschen gerade bestätigt werden soll. */
  protected readonly deleteTarget = signal<ProjectChat | null>(null);
  private readonly chatActivity = inject(ChatActivityStore);

  /** Workspace aus der URL; ausserhalb eines Workspaces (z. B. Server-Status) der zuletzt verwendete. */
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
    effect(() => {
      const workspaceId = this.workspace()?.id;
      untracked(() => {
        this.chatActivity.watch(workspaceId);
      });
    });

    // Die Chats des offenen Projekts stehen in der Seitenleiste unter dem Projekt.
    effect(() => {
      const workspaceId = this.workspace()?.id;
      const projectId = this.activeProjectId();
      untracked(() => {
        this.projectChats.watch(workspaceId ?? "", workspaceId === undefined ? null : projectId);
      });
    });

    // Die Seitenleiste «Läufe» folgt allen Projekten des offenen Workspaces.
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

    // Statuspunkte der Hosts aktuell halten.
    toObservable(computed(() => this.workspace()?.id))
      .pipe(
        switchMap((id) => (id === undefined ? EMPTY : timer(HOST_REFRESH_MS, HOST_REFRESH_MS).pipe(map(() => id)))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((id) => {
        this.workspaceState.refreshHosts(id);
      });

    // Nach jeder Navigation schliesst sich das Schubfach.
    this.router.events
      .pipe(
        filter((event) => event instanceof NavigationEnd),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.drawerOpen.set(false);
        // Auf Mobil liegt «Läufe» über dem Inhalt: nach der Navigation zu.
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

  /** Status eines Projekts (aus allen seinen Chats) bzw. eines Chats: Spinner oder gelber Punkt. */
  protected projectActivityOf(projectId: string): ChatActivityKind | undefined {
    return projectActivity(this.chatActivity.activity(), projectId);
  }

  protected chatActivityOf(projectId: string, chatId: string | null): ChatActivityKind | undefined {
    return this.chatActivity.byChat().get(chatKey(projectId, chatId));
  }

  protected activityLabel(state: ChatActivityKind): string {
    return state === "attention" ? "Deine Eingabe ist gefragt" : "Es wird gerade gearbeitet";
  }

  protected archiveChat(workspaceId: string, projectId: string, chatId: string): void {
    this.chatError.set(null);
    this.projectChats.archive(chatId)?.subscribe({
      next: () => {
        this.leaveChat(workspaceId, projectId, chatId);
      },
      error: () => {
        this.chatError.set("Der Chat konnte nicht archiviert werden.");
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
        this.chatError.set(apiErrorMessage(error, "Der Chat konnte nicht gelöscht werden."));
      },
    });
  }

  /** War der archivierte oder gelöschte Chat offen, geht es in den Hauptchat. */
  private leaveChat(workspaceId: string, projectId: string, chatId: string): void {
    if (this.activeChatId() === chatId) {
      void this.router.navigate(["/w", workspaceId, "p", projectId], { queryParams: { chat: null, job: null }, queryParamsHandling: "merge" });
    }
  }

  /** Legt einen neuen Chat im Projekt an und öffnet ihn. */
  protected newChat(workspaceId: string, projectId: string): void {
    this.chatError.set(null);
    this.projectChats.create(workspaceId, projectId).subscribe({
      next: (chat) => {
        this.chatsOpen.set(true);
        void this.router.navigate(["/w", workspaceId, "p", projectId], { queryParams: { chat: chat.id } });
      },
      error: () => {
        this.chatError.set("Der Chat konnte nicht angelegt werden.");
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
        // 401 behandelt der Interceptor; bei anderen Fehlern bleibt die Seite stehen.
      },
    });
  }
}
