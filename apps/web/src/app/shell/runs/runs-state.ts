import { DOCUMENT } from "@angular/common";
import { computed, DestroyRef, effect, inject, Injectable, signal, untracked } from "@angular/core";
import type { Project, SidebarJob } from "@orca/protocol";
import type { Subscription } from "rxjs";
import { ApiClient } from "../../api/api-client";
import { ProjectStream } from "../../realtime/project-stream";
import { Clock } from "../../ui/clock";
import { type RunGroupKey, applyRunUpdate, runGroups } from "./runs";

export const RUNS_PANEL_OPEN_KEY = "hello-orca.runs-panel.open";
export const RUNS_COLLAPSED_KEY = "hello-orca.runs-panel.collapsed";
/** Ab dieser Breite steht die Seitenleiste neben dem Inhalt, darunter liegt sie als Schubfach darüber. */
export const RUNS_DOCKED_QUERY = "(min-width: 60.0625rem)";
/** Nach Ereignissen, die Pull Requests ändern können, lädt die Liste nach dieser Pause neu. */
const RELOAD_DELAY_MS = 3000;

/**
 * Stand der Seitenleiste «Läufe»: alle Jobs und Koordinator-Läufe des offenen Workspaces über alle Projekte, gruppiert in
 * Aktiv, Inaktiv und Gelöst. Lädt einmal, folgt danach dem Live-Stream aller Projekte und lädt nach einem
 * Verbindungsabbruch neu. Ob die Leiste offen ist und welche Gruppen eingeklappt sind, merkt sich der Browser.
 */
@Injectable({ providedIn: "root" })
export class RunsState {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly clock = inject(Clock);
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly storage = this.window?.localStorage;

  private readonly jobs = signal<readonly SidebarJob[]>([]);
  private readonly projects = signal<readonly Project[]>([]);
  private readonly workspace = signal<string | undefined>(undefined);
  private readonly openSignal = signal(this.initiallyOpen());
  private readonly collapsedSignal = signal<ReadonlySet<RunGroupKey>>(this.initiallyCollapsed());

  readonly workspaceId = this.workspace.asReadonly();
  readonly open = this.openSignal.asReadonly();
  readonly collapsed = this.collapsedSignal.asReadonly();
  private readonly projectNames = computed(() => new Map(this.projects().map((project) => [project.id, project.name])));
  readonly groups = computed(() => runGroups(this.jobs(), this.projectNames(), this.clock.now()));
  readonly activeCount = computed(() => this.groups().find((group) => group.key === "active")?.items.length ?? 0);
  readonly attentionCount = computed(() => this.groups().reduce((sum, group) => sum + group.items.filter((item) => item.attention).length, 0));

  private readonly follows = new Map<string, () => void>();
  private request: Subscription | undefined;
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;
  private wasOpen = false;
  private dropped = false;

  constructor() {
    const destroyRef = inject(DestroyRef);
    // Nach einem Abbruch können Ereignisse fehlen: bei der Wiederverbindung neu laden.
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
        // Pull Requests kommen nicht mit dem Ereignis: nach Ende oder neuem Change-Set-Stand nachladen.
        if (before?.status !== event.job.status || before.changeSetStatus !== event.job.changeSetStatus) {
          this.scheduleReload();
        }
      } else if (event.type === "projectDeleted") {
        this.jobs.update((list) => list.filter((job) => job.projectId !== event.projectId));
      }
    });

    destroyRef.onDestroy(() => {
      subscription.unsubscribe();
      this.request?.unsubscribe();
      clearTimeout(this.reloadTimer);
      this.releaseAll();
    });
  }

  /** Beobachtet den Workspace mit seinen Projekten; neue Projekte kommen dazu, gelöschte fallen weg. */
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
    this.request?.unsubscribe();
    this.releaseAll();
  }

  /** `true`, wenn die Leiste neben dem Inhalt steht (breiter Bildschirm), sonst als Schubfach darüber. */
  docked(): boolean {
    const view = this.window;
    return view !== null && typeof view.matchMedia === "function" ? view.matchMedia(RUNS_DOCKED_QUERY).matches : true;
  }

  setOpen(open: boolean): void {
    this.openSignal.set(open);
    // Nur auf breiten Bildschirmen gemerkt; das Schubfach auf Mobil startet immer geschlossen.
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

  private load(): void {
    const workspaceId = this.workspace();
    this.request?.unsubscribe();
    if (workspaceId === undefined) {
      return;
    }
    this.request = this.api.listSidebarJobs(workspaceId).subscribe({
      next: (response) => {
        if (workspaceId === this.workspace()) {
          this.jobs.set(response.jobs);
        }
      },
      error: () => {
        // Die Liste bleibt, wie sie ist; der Stream oder die nächste Wiederverbindung bringt sie wieder auf Stand.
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
