import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideChevronDown, lucideChevronRight, lucideSparkles } from "@ng-icons/lucide";
import type { Job, Project } from "@orca/protocol";
import type { Subscription } from "rxjs";
import { ApiClient } from "../../api/api-client";
import { jobNumberLabel } from "../../chat/job-labels";
import { ProjectStream } from "../../realtime/project-stream";
import { Clock } from "../../ui/clock";
import { activeJobItems, applyJobUpdate, attentionCount } from "./active-jobs";

export const ACTIVE_JOBS_COLLAPSED_KEY = "orca.sidebar.activeCollapsed";

/**
 * Bereich «Aktiv» der Seitenleiste: alle offenen Jobs und Koordinator-Läufe des Workspaces über alle Projekte, mit
 * Agent, Projekt, Tätigkeit und Dauer. Was auf dich wartet, steht zuoberst und ist hervorgehoben. Die Liste lädt
 * einmal und folgt danach dem Live-Stream aller Projekte; nach einem Verbindungsabbruch lädt sie neu. Ein Klick öffnet
 * den Job-Thread im Projekt. Der Bereich lässt sich einklappen (gemerkt im Browser).
 */
@Component({
  selector: "orca-active-jobs-nav",
  imports: [RouterLink, NgIcon],
  providers: [provideIcons({ lucideChevronDown, lucideChevronRight, lucideSparkles })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./active-jobs-nav.html",
  styleUrl: "./active-jobs-nav.css",
})
export class ActiveJobsNav {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private readonly clock = inject(Clock);
  private readonly storage = inject(DOCUMENT).defaultView?.localStorage;
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projects = input.required<readonly Project[]>();

  private readonly jobs = signal<readonly Job[]>([]);
  protected readonly collapsed = signal(this.storage?.getItem(ACTIVE_JOBS_COLLAPSED_KEY) === "1");

  private readonly projectNames = computed(() => new Map(this.projects().map((project) => [project.id, project.name])));
  protected readonly items = computed(() => activeJobItems(this.jobs(), this.projectNames(), this.clock.now()));
  protected readonly attention = computed(() => attentionCount(this.items()));

  /** Freigaben der Stream-Abos je Projekt. */
  private readonly follows = new Map<string, () => void>();
  private request: Subscription | undefined;
  private loadedFor: string | undefined;
  private wasOpen = false;
  /** Die Verbindung war offen und brach ab; beim nächsten Öffnen fehlen vielleicht Ereignisse. */
  private dropped = false;

  constructor() {
    // Workspace gewechselt: neu laden.
    effect(() => {
      const id = this.workspaceId();
      untracked(() => {
        if (id !== this.loadedFor) {
          this.loadedFor = id;
          this.jobs.set([]);
          this.load();
        }
      });
    });

    // Allen Projekten des Workspaces folgen; neue Projekte kommen dazu, gelöschte fallen weg.
    effect(() => {
      const ids = new Set(this.projects().map((project) => project.id));
      untracked(() => {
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
      });
    });

    // Nach einem Abbruch können Ereignisse fehlen: bei jeder Wiederverbindung neu laden.
    effect(() => {
      const open = this.stream.status() === "open";
      untracked(() => {
        if (this.wasOpen && !open) {
          this.dropped = true;
        } else if (open && this.dropped && this.loadedFor !== undefined) {
          this.dropped = false;
          this.load();
        }
        this.wasOpen = open;
      });
    });

    this.stream.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event.type === "jobUpdated" && this.projectNames().has(event.projectId)) {
        this.jobs.update((list) => applyJobUpdate(list, event.job));
      } else if (event.type === "projectDeleted") {
        this.jobs.update((list) => list.filter((job) => job.projectId !== event.projectId));
      }
    });

    this.destroyRef.onDestroy(() => {
      this.request?.unsubscribe();
      for (const release of this.follows.values()) {
        release();
      }
      this.follows.clear();
    });
  }

  protected toggle(): void {
    const next = !this.collapsed();
    this.collapsed.set(next);
    if (next) {
      this.storage?.setItem(ACTIVE_JOBS_COLLAPSED_KEY, "1");
    } else {
      this.storage?.removeItem(ACTIVE_JOBS_COLLAPSED_KEY);
    }
  }

  protected numberLabel(job: Job): string {
    return jobNumberLabel(job);
  }

  private load(): void {
    const workspaceId = this.workspaceId();
    this.request?.unsubscribe();
    this.request = this.api.listActiveJobs(workspaceId).subscribe({
      next: (response) => {
        if (workspaceId === this.loadedFor) {
          this.jobs.set(response.jobs);
        }
      },
      error: () => {
        // Die Liste bleibt, wie sie ist; der Stream oder die nächste Wiederverbindung bringt sie wieder auf Stand.
      },
    });
  }
}
