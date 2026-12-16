import { ChangeDetectionStrategy, Component, effect, inject, input, OnInit, output, signal, untracked } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router } from "@angular/router";
import type { ProjectDetail } from "@orca/protocol";
import { map } from "rxjs";
import { BoardView } from "../board/board-view";
import { ChatStore } from "../chat/chat-store";
import { ProjectChat } from "../chat/project-chat";
import { ThreadPanel } from "../chat/thread-panel";
import { clampWidth, type PanelWidthLimits, loadWidth, saveWidth } from "../ui/panel-width";
import { ResizeHandle } from "../ui/resize-handle";
import { JobsView } from "./jobs-view";
import { ProjectFilesSection } from "./project-files-section";
import type { ProjectLocation } from "./project-location";
import { ProjectSettings } from "./project-settings";

type PanelKey = "job" | "boardChat" | "boardSide";

/**
 * Inhalt der Projektseite unter der Kopfleiste: Chat, Jobs, Ablage oder Einstellungen, dazu rechts der geöffnete Auftrag als
 * Seitenbereich (auf schmalen Bildschirmen als Vollbild). Hier lebt der Chat-Zustand, damit Chat, Jobliste und
 * Seitenbereich ihn teilen. Der geöffnete Auftrag steht in der URL (`?job=<Job-ID>`), damit Neuladen ihn behält.
 */
@Component({
  selector: "orca-project-body",
  imports: [ProjectChat, JobsView, BoardView, ProjectFilesSection, ProjectSettings, ThreadPanel, ResizeHandle],
  providers: [ChatStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="main-col">
      <section id="panel-chat" class="panel" role="tabpanel" aria-labelledby="tab-chat" [hidden]="location().tab !== 'chat'">
        <orca-project-chat [projectName]="project().name" />
      </section>

      @if (location().tab === "jobs") {
        <section id="panel-jobs" class="panel scroll" role="tabpanel" aria-labelledby="tab-jobs">
          <orca-jobs-view />
        </section>
      }

      @if (location().tab === "board") {
        <section id="panel-board" class="panel" role="tabpanel" aria-labelledby="tab-board">
          <orca-board-view
            [workspaceId]="workspaceId()"
            [projectId]="project().id"
            [chatOpen]="boardChatOpen()"
            (toggleChat)="boardChatOpen.set(!boardChatOpen())"
            (taskStarted)="boardChatOpen.set(true)"
          />
        </section>
      }

      @if (location().tab === "files") {
        <section id="panel-files" class="panel scroll" role="tabpanel" aria-labelledby="tab-files">
          <orca-project-files [workspaceId]="workspaceId()" [projectId]="project().id" />
        </section>
      }

      @if (location().tab === "settings") {
        <section id="panel-settings" class="panel" role="tabpanel" aria-labelledby="tab-settings">
          <orca-project-settings
            [workspaceId]="workspaceId()"
            [projectId]="project().id"
            [projectName]="project().name"
            [repositories]="project().repositories"
            [section]="location().section"
            [canAdmin]="canAdmin()"
          />
        </section>
      }
    </div>

    @if (boardSide() && location().tab === "chat") {
      <div class="side board-side" data-testid="board-side" [style.inline-size.px]="widthOf('boardSide')">
        <orca-resize-handle
          [width]="widthOf('boardSide')"
          [min]="limits('boardSide').min"
          [max]="limits('boardSide').max"
          (widthChange)="setWidth('boardSide', $event)"
          (commit)="commitWidth('boardSide')"
          (resetWidth)="resetWidth('boardSide')"
        />
        <orca-board-view [workspaceId]="workspaceId()" [projectId]="project().id" [compact]="true" [closeBoard]="closeBoard" />
      </div>
    }

    @if (location().tab === "board" && boardChatOpen()) {
      <div class="side board-chat" data-testid="board-chat-side" [style.inline-size.px]="widthOf('boardChat')">
        <orca-resize-handle
          [width]="widthOf('boardChat')"
          [min]="limits('boardChat').min"
          [max]="limits('boardChat').max"
          (widthChange)="setWidth('boardChat', $event)"
          (commit)="commitWidth('boardChat')"
          (resetWidth)="resetWidth('boardChat')"
        />
        @if (store.openThreadId() !== null) {
          <orca-thread-panel />
        } @else {
          <orca-project-chat [projectName]="project().name" />
        }
      </div>
    }

    @if (store.openThreadId() !== null && location().tab !== "settings" && location().tab !== "board") {
      <div class="side" data-testid="job-side" [style.inline-size.px]="widthOf('job')">
        <orca-resize-handle
          [width]="widthOf('job')"
          [min]="limits('job').min"
          [max]="limits('job').max"
          (widthChange)="setWidth('job', $event)"
          (commit)="commitWidth('job')"
          (resetWidth)="resetWidth('job')"
        />
        <orca-thread-panel />
      </div>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex: 1;
      min-block-size: 0;
    }
    .main-col {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-inline-size: 0;
      min-block-size: 0;
    }
    .panel {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-block-size: 0;
    }
    .panel.scroll {
      display: block;
      overflow-y: auto;
      padding: calc(var(--spacing) * 6);
    }
    .side {
      position: relative;
      flex: none;
      min-block-size: 0;
      border-inline-start: var(--border-width) solid var(--border);
      background: var(--card);
    }
    .board-chat {
      display: flex;
      flex-direction: column;
    }
    .board-side {
      display: flex;
      background: var(--board-bg);
    }
    @media (max-width: 48rem) {
      .side {
        position: fixed;
        inset: 0;
        z-index: 40;
        inline-size: auto !important;
        border-inline-start: 0;
      }
      .panel.scroll {
        padding: calc(var(--spacing) * 3);
      }
    }
  `,
})
export class ProjectBody implements OnInit {
  protected readonly store = inject(ChatStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  readonly workspaceId = input.required<string>();
  readonly project = input.required<ProjectDetail>();
  readonly location = input.required<ProjectLocation>();
  readonly canAdmin = input(true);
  /** Board als Seitenbereich neben dem Chat. */
  readonly boardSide = input(false);
  readonly closeBoardSide = output();
  protected readonly closeBoard = (): void => {
    this.closeBoardSide.emit();
  };

  /** Chat (oder geöffneter Auftrag) neben dem Board-Reiter; auf breiten Bildschirmen anfangs offen. */
  protected readonly boardChatOpen = signal(typeof matchMedia === "function" && matchMedia("(min-width: 80rem)").matches);

  /** Vom Nutzer gezogene Breiten der Seitenbereiche in Pixeln; `null` heisst Standardbreite. */
  private readonly widths = signal<Record<PanelKey, number | null>>({
    job: loadWidth("job"),
    boardChat: loadWidth("boardChat"),
    boardSide: loadWidth("boardSide"),
  });

  /** Mindest- und Höchstbreite: der Hauptbereich behält mindestens 22 rem. */
  protected limits(key: PanelKey): PanelWidthLimits {
    const viewport = typeof window === "undefined" ? 1280 : window.innerWidth;
    return { min: key === "boardSide" ? 320 : 280, max: Math.max(320, viewport - 352) };
  }

  private defaultWidth(key: PanelKey): number {
    if (key !== "boardSide") {
      return 420;
    }
    const viewport = typeof window === "undefined" ? 1280 : window.innerWidth;
    return Math.min(viewport * 0.48, 896);
  }

  protected widthOf(key: PanelKey): number {
    return clampWidth(this.widths()[key] ?? this.defaultWidth(key), this.limits(key));
  }

  protected setWidth(key: PanelKey, width: number): void {
    this.widths.update((current) => ({ ...current, [key]: clampWidth(width, this.limits(key)) }));
  }

  protected commitWidth(key: PanelKey): void {
    saveWidth(key, this.widths()[key]);
  }

  protected resetWidth(key: PanelKey): void {
    this.widths.update((current) => ({ ...current, [key]: null }));
    saveWidth(key, null);
  }

  private readonly jobParam = toSignal(this.route.queryParamMap.pipe(map((params) => params.get("job"))), { initialValue: null });
  /** Der gewählte Chat (`?chat=<ID>`); ohne Parameter der Hauptchat. */
  private readonly chatParam = toSignal(this.route.queryParamMap.pipe(map((params) => params.get("chat"))), { initialValue: this.route.snapshot.queryParamMap.get("chat") });
  /** Die Job-ID, die zuletzt zwischen URL und Zustand abgeglichen wurde. */
  private applied: string | null = null;

  constructor() {
    effect(() => {
      const chatId = this.chatParam();
      untracked(() => {
        this.store.selectChat(chatId);
      });
    });
    // URL → Zustand: `?job=` öffnet den Auftrag, sobald die Jobs geladen sind; ohne Parameter schliesst der Bereich.
    effect(() => {
      const param = this.jobParam();
      const jobs = this.store.jobs();
      untracked(() => {
        if (param === null) {
          if (this.applied !== null) {
            this.applied = null;
            this.store.closeThread();
          }
          return;
        }
        if (param === this.applied) {
          return;
        }
        const job = jobs.find((candidate) => candidate.id === param);
        if (job !== undefined) {
          this.applied = param;
          this.store.openThread(job.threadRootMessageId);
        }
      });
    });
    // Zustand → URL: ein geöffneter oder geschlossener Auftrag landet im Parameter `job`.
    effect(() => {
      const openId = this.store.openJob()?.id ?? null;
      const threadOpen = this.store.openThreadId() !== null;
      untracked(() => {
        if (openId !== null && openId !== this.applied) {
          this.applied = openId;
          this.setJobParam(openId);
        } else if (!threadOpen && this.applied !== null && this.jobParam() === this.applied) {
          this.setJobParam(null);
        }
      });
    });
  }

  ngOnInit(): void {
    this.store.selectChat(this.chatParam());
    this.store.start(this.workspaceId(), this.project().id);
  }

  private setJobParam(job: string | null): void {
    void this.router.navigate([], { relativeTo: this.route, queryParams: { job }, queryParamsHandling: "merge", replaceUrl: job === null });
  }
}
