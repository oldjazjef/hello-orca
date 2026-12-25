import { JOB_LINKS, type JobLinks } from "../chat/job-links";
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, OnInit, output, signal, untracked } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router } from "@angular/router";
import type { Project, ProjectDetail } from "@orca/protocol";
import { map } from "rxjs";
import { BoardView } from "../board/board-view";
import { ChatStore } from "../chat/chat-store";
import { ProjectChat } from "../chat/project-chat";
import { ThreadPanel } from "../chat/thread-panel";
import { clampWidth, type PanelWidthLimits, loadWidth, saveWidth } from "../ui/panel-width";
import { ResizeHandle } from "../ui/resize-handle";
import { TabBar, type TabItem } from "../ui/tab-bar";
import { t } from "../i18n/i18n";
import { ProjectKnowledge } from "../knowledge/project-knowledge";
import { JobsView } from "./jobs-view";
import { ProjectFilesSection } from "./project-files-section";
import { ReferencesSection } from "./references-section";
import { type FilesView, filesViewOf, type ProjectLocation } from "./project-location";
import { ProjectSettings } from "./project-settings";

type PanelKey = "job" | "boardChat" | "boardSide";

/**
 * Content of the project page below the header: chat, jobs, files or settings, plus the opened task on the right as a
 * side panel (full screen on narrow screens). The chat state lives here so chat, job list and side panel share it.
 * The opened task is in the URL (`?job=<job id>`) so reloading keeps it.
 */
@Component({
  selector: "orca-project-body",
  imports: [ProjectChat, JobsView, BoardView, ProjectFilesSection, ReferencesSection, ProjectKnowledge, ProjectSettings, ThreadPanel, ResizeHandle, TabBar],
  providers: [
    ChatStore,
    {
      provide: JOB_LINKS,
      useFactory: (store: ChatStore): JobLinks => ({ has: (jobNumber) => store.jobByNumber(jobNumber) !== undefined, open: (jobNumber) => { store.openJobNumber(jobNumber); } }),
      deps: [ChatStore],
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="main-col">
      <section id="panel-chat" class="panel" role="tabpanel" aria-labelledby="tab-chat" [hidden]="location().tab !== 'chat'">
        <orca-project-chat [projectName]="project().name" />
      </section>

      @if (location().tab === "jobs") {
        <section id="panel-jobs" class="panel scroll" role="tabpanel" aria-labelledby="tab-jobs">
          <orca-jobs-view [workspaceId]="workspaceId()" [projectId]="project().id" />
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
        <section id="panel-files" class="panel files-panel" role="tabpanel" aria-labelledby="tab-files">
          <orca-tab-bar class="files-tabs" [tabs]="filesTabs()" [active]="'files-' + filesView()" [label]="t('project.filesViews.label')" (selected)="selectFilesView($event)" />
          @if (filesView() === "references") {
            <div id="panel-files-references" class="files-view" role="tabpanel" aria-labelledby="tab-files-references">
              <orca-references [workspaceId]="workspaceId()" [projectId]="project().id" />
            </div>
          } @else {
            <div id="panel-files-list" class="files-view" role="tabpanel" aria-labelledby="tab-files-list">
              <orca-project-files [workspaceId]="workspaceId()" [projectId]="project().id" />
            </div>
          }
        </section>
      }

      @if (location().tab === "knowledge") {
        <section id="panel-knowledge" class="panel files-panel" role="tabpanel" aria-labelledby="tab-knowledge">
          <orca-project-knowledge [workspaceId]="workspaceId()" [projectId]="project().id" />
        </section>
      }

      @if (location().tab === "settings") {
        <section id="panel-settings" class="panel" role="tabpanel" aria-labelledby="tab-settings">
          <orca-project-settings
            [workspaceId]="workspaceId()"
            [projectId]="project().id"
            [projectName]="project().name"
            [projectDescription]="project().description"
            (projectChanged)="projectChanged.emit($event)"
            [repositories]="project().repositories"
            [remoteWorkAllowed]="project().remoteWorkAllowed"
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

    @if (store.openThreadId() !== null && location().tab !== "settings" && location().tab !== "board" && location().tab !== "knowledge") {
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
    /* Files: the tabs and the head of each view stay put, only the list below scrolls. */
    .files-panel {
      padding: calc(var(--spacing) * 6) calc(var(--spacing) * 6) 0;
    }
    .files-tabs {
      display: block;
      flex: none;
      margin-block-end: calc(var(--spacing) * 5);
    }
    .files-view {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-block-size: 0;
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
      .files-panel {
        padding: calc(var(--spacing) * 3) calc(var(--spacing) * 3) 0;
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
  /** Board as a side panel next to the chat. */
  readonly boardSide = input(false);
  readonly closeBoardSide = output();
  /** Name or description of the project were saved. */
  readonly projectChanged = output<Project>();
  protected readonly closeBoard = (): void => {
    this.closeBoardSide.emit();
  };

  /** Chat (or opened task) next to the board tab; initially open on wide screens. */
  protected readonly boardChatOpen = signal(typeof matchMedia === "function" && matchMedia("(min-width: 80rem)").matches);

  /** Panel widths dragged by the user, in pixels; `null` means default width. */
  private readonly widths = signal<Record<PanelKey, number | null>>({
    job: loadWidth("job"),
    boardChat: loadWidth("boardChat"),
    boardSide: loadWidth("boardSide"),
  });

  /** Minimum and maximum width: the main area keeps at least 22 rem. */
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

  protected readonly t = t;
  /** Sub-view of the files tab (`?view=references`); files by default. */
  protected readonly filesView = toSignal(this.route.queryParamMap.pipe(map((params) => filesViewOf(params.get("view")))), {
    initialValue: filesViewOf(this.route.snapshot.queryParamMap.get("view")),
  });
  protected readonly filesTabs = computed<readonly TabItem[]>(() => [
    { id: "files-list", label: t("project.filesViews.list") },
    { id: "files-references", label: t("project.filesViews.references") },
  ]);

  protected selectFilesView(id: string): void {
    const view: FilesView = id === "files-references" ? "references" : "list";
    void this.router.navigate([], { relativeTo: this.route, queryParams: { view: view === "list" ? null : view }, queryParamsHandling: "merge" });
  }

  private readonly jobParam = toSignal(this.route.queryParamMap.pipe(map((params) => params.get("job"))), { initialValue: null });
  /** The selected chat (`?chat=<id>`); without the parameter, the main chat. */
  private readonly chatParam = toSignal(this.route.queryParamMap.pipe(map((params) => params.get("chat"))), { initialValue: this.route.snapshot.queryParamMap.get("chat") });
  /** The job ID last synced between URL and state. */
  private applied: string | null = null;

  constructor() {
    effect(() => {
      const chatId = this.chatParam();
      untracked(() => {
        this.store.selectChat(chatId);
      });
    });
    // URL → state: `?job=` opens the task once the jobs are loaded; without the parameter the panel closes.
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
    // State → URL: an opened or closed task ends up in the `job` parameter.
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
