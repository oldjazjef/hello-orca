import { DOCUMENT } from "@angular/common";
import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from "@angular/core";
import type { Project, SidebarJob, SidebarSchedule } from "@orca/protocol";
import type { Subscription } from "rxjs";
import { ApiClient } from "../../api/api-client";
import { AttentionSettings } from "../../attention/attention-settings";
import { ProjectStream } from "../../realtime/project-stream";
import { Clock } from "../../ui/clock";
import { type RunGroupKey, applyRunUpdate, runGroups } from "./runs";

export const RUNS_PANEL_OPEN_KEY = "hello-orca.runs-panel.open";
export const RUNS_COLLAPSED_KEY = "hello-orca.runs-panel.collapsed";
export const RUNS_SCHEDULED_COLLAPSED_KEY = "hello-orca.runs-panel.scheduled-collapsed";
/** From this width the sidebar sits next to the content; below it, it overlays the content as a drawer. */
export const RUNS_DOCKED_QUERY = "(min-width: 60.0625rem)";
/** After events that can change pull requests, the list reloads after this pause. */
const RELOAD_DELAY_MS = 3000;

/**
 * State of the «Runs» sidebar: all jobs and coordinator runs of the open workspace across all projects, grouped into
 * Active, Inactive and Resolved. Loads once, then follows the live stream of all projects and reloads after a lost
 * connection. The browser remembers whether the panel is open and which groups are collapsed.
 */
@Injectable({ providedIn: "root" })
export class RunsState {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly clock = inject(Clock);
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly storage = this.window?.localStorage;

  private readonly jobs = signal<readonly SidebarJob[]>([]);
  private readonly scheduleList = signal<readonly SidebarSchedule[]>([]);
  private readonly scheduledCollapsedSignal = signal(this.storage?.getItem(RUNS_SCHEDULED_COLLAPSED_KEY) === "1");
  private readonly projects = signal<readonly Project[]>([]);
  private readonly workspace = signal<string | undefined>(undefined);
  private readonly openSignal = signal(this.initiallyOpen());
  private readonly collapsedSignal = signal<ReadonlySet<RunGroupKey>>(this.initiallyCollapsed());

  readonly workspaceId = this.workspace.asReadonly();
  readonly open = this.openSignal.asReadonly();
  readonly collapsed = this.collapsedSignal.asReadonly();
  readonly scheduledCollapsed = this.scheduledCollapsedSignal.asReadonly();
  /** Switched-on schedules of the workspace's projects, the next run first. */
  readonly schedules = computed(() => this.scheduleList().filter((schedule) => this.projectNames().has(schedule.projectId)));
  private readonly projectNames = computed(() => new Map(this.projects().map((project) => [project.id, project.name])));
  private readonly attentionSettings = inject(AttentionSettings);
  readonly groups = computed(() => runGroups(this.jobs(), this.projectNames(), this.clock.now(), this.attentionSettings.value()));
  readonly activeCount = computed(() => this.groups().find((group) => group.key === "active")?.items.length ?? 0);
  readonly attentionCount = computed(() => this.groups().reduce((sum, group) => sum + group.items.filter((item) => item.attention).length, 0));

  private readonly follows = new Map<string, () => void>();
  private request: Subscription | undefined;
  private scheduleRequest: Subscription | undefined;
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;
  private wasOpen = false;
  private dropped = false;

  constructor() {
    const destroyRef = inject(DestroyRef);
    // Events may be missing after a disconnect: reload on reconnect.
    effect(() => {
      const connected = this.stream.status() === "open";
      untracked(() => {
        if (this.wasOpen && !connected) {
          this.dropped = true;
        } else if (connected && this.dropped) {
          this.dropped = false;
          this.load();
        }
        this.wasOpen = connected;
      });
    });

    const subscription = this.stream.events.subscribe((event) => {
      if (event.type === "jobUpdated" && this.projectNames().has(event.projectId)) {
        const before = this.jobs().find((job) => job.id === event.job.id);
        this.jobs.update((list) => applyRunUpdate(list, event.job));
        // Pull requests do not come with the event: reload after the end or a new change set state.
        if (before?.status !== event.job.status || before.changeSetStatus !== event.job.changeSetStatus) {
          this.scheduleReload();
        }
        if (event.job.schedule !== null && before === undefined) {
          this.loadSchedules();
        }
      } else if (event.type === "schedulesChanged" && this.projectNames().has(event.projectId)) {
        this.loadSchedules();
      } else if (event.type === "projectDeleted") {
        this.jobs.update((list) => list.filter((job) => job.projectId !== event.projectId));
        this.scheduleList.update((list) => list.filter((schedule) => schedule.projectId !== event.projectId));
      }
    });

    destroyRef.onDestroy(() => {
      subscription.unsubscribe();
      this.request?.unsubscribe();
      this.scheduleRequest?.unsubscribe();
      clearTimeout(this.reloadTimer);
      this.releaseAll();
    });
  }

  /** Watches the workspace with its projects; new projects are added, deleted ones dropped. */
  watch(workspaceId: string, projects: readonly Project[]): void {
    this.projects.set(projects);
    if (workspaceId !== this.workspace()) {
      this.workspace.set(workspaceId);
      this.jobs.set([]);
      this.load();
    }
    const ids = new Set(projects.map((project) => project.id));
    for (const [id, release] of this.follows) {
      if (!ids.has(id)) {
        release();
        this.follows.delete(id);
      }
    }
    for (const id of ids) {
      if (!this.follows.has(id)) {
        this.follows.set(id, this.stream.follow(id));
      }
    }
  }

  /** Ausserhalb eines Workspaces: nichts beobachten. */
  stop(): void {
    this.workspace.set(undefined);
    this.projects.set([]);
    this.jobs.set([]);
    this.scheduleList.set([]);
    this.request?.unsubscribe();
    this.scheduleRequest?.unsubscribe();
    this.releaseAll();
  }

  /** `true` if the panel sits next to the content (wide screen), otherwise it overlays as a drawer. */
  docked(): boolean {
    const view = this.window;
    return view !== null && typeof view.matchMedia === "function" ? view.matchMedia(RUNS_DOCKED_QUERY).matches : true;
  }

  setOpen(open: boolean): void {
    this.openSignal.set(open);
    // Only remembered on wide screens; the drawer on mobile always starts closed.
    if (this.docked()) {
      this.storage?.setItem(RUNS_PANEL_OPEN_KEY, open ? "1" : "0");
    }
  }

  toggle(): void {
    this.setOpen(!this.openSignal());
  }

  toggleGroup(key: RunGroupKey): void {
    const next = new Set(this.collapsedSignal());
    if (!next.delete(key)) {
      next.add(key);
    }
    this.collapsedSignal.set(next);
    this.storage?.setItem(RUNS_COLLAPSED_KEY, JSON.stringify([...next]));
  }

  projectName(projectId: string): string {
    return this.projectNames().get(projectId) ?? "";
  }

  toggleScheduled(): void {
    const next = !this.scheduledCollapsedSignal();
    this.scheduledCollapsedSignal.set(next);
    this.storage?.setItem(RUNS_SCHEDULED_COLLAPSED_KEY, next ? "1" : "0");
  }

  private loadSchedules(): void {
    const workspaceId = this.workspace();
    this.scheduleRequest?.unsubscribe();
    if (workspaceId === undefined) {
      return;
    }
    this.scheduleRequest = this.api.listSidebarSchedules(workspaceId).subscribe({
      next: (response) => {
        if (workspaceId === this.workspace()) {
          this.scheduleList.set(response.schedules);
        }
      },
      error: () => {
        // Stays as it is; the next change reloads.
      },
    });
  }

  private load(): void {
    const workspaceId = this.workspace();
    this.request?.unsubscribe();
    if (workspaceId === undefined) {
      return;
    }
    this.loadSchedules();
    this.request = this.api.listSidebarJobs(workspaceId).subscribe({
      next: (response) => {
        if (workspaceId === this.workspace()) {
          this.jobs.set(response.jobs);
        }
      },
      error: () => {
        // The list stays as it is; the stream or the next reconnect brings it up to date.
      },
    });
  }

  private scheduleReload(): void {
    clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = undefined;
      this.load();
    }, RELOAD_DELAY_MS);
  }

  private releaseAll(): void {
    for (const release of this.follows.values()) {
      release();
    }
    this.follows.clear();
  }

  private initiallyOpen(): boolean {
    if (!this.docked()) {
      return false;
    }
    return this.storage?.getItem(RUNS_PANEL_OPEN_KEY) !== "0";
  }

  private initiallyCollapsed(): ReadonlySet<RunGroupKey> {
    const raw = this.storage?.getItem(RUNS_COLLAPSED_KEY) ?? null;
    if (raw === null) {
      return new Set<RunGroupKey>(["resolved"]);
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return new Set(Array.isArray(parsed) ? parsed.filter((entry): entry is RunGroupKey => entry === "active" || entry === "inactive" || entry === "resolved") : []);
    } catch {
      return new Set<RunGroupKey>(["resolved"]);
    }
  }
}
