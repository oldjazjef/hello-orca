import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { RouterLink } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideCalendarClock, lucideChevronDown, lucideChevronRight, lucideCircleCheck, lucideCircleDashed, lucideCircleX, lucideGitMerge, lucideGitPullRequest, lucideSparkles, lucideX } from "@ng-icons/lucide";
import type { SidebarPullRequest, SidebarSchedule } from "@orca/protocol";
import { t } from "../../i18n/i18n";
import { describeSchedule, untilText } from "../../schedules/schedule-text";
import { Clock } from "../../ui/clock";
import { clampWidth, loadWidth, type PanelWidthLimits, saveWidth } from "../../ui/panel-width";
import { ResizeHandle } from "../../ui/resize-handle";
import type { RunGroupKey } from "./runs";
import { RunsState } from "./runs-state";

const WIDTH_KEY = "runs";
const DEFAULT_WIDTH = 320;

/**
 * «Runs» sidebar on the right edge, as in Claude: all jobs and coordinator runs of the workspace in the groups
 * Active, Inactive and Resolved (collapsible). Each entry shows title, project and agent, a status line, time and the
 * pull requests; a click opens the job thread. The width can be dragged at the left edge.
 */
@Component({
  selector: "orca-runs-panel",
  imports: [RouterLink, NgIcon, ResizeHandle],
  providers: [
    provideIcons({ lucideCalendarClock, lucideChevronDown, lucideChevronRight, lucideCircleCheck, lucideCircleDashed, lucideCircleX, lucideGitMerge, lucideGitPullRequest, lucideSparkles, lucideX }),
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: "complementary",
    "data-testid": "runs-panel",
    "[attr.aria-label]": "t('shell.runs.title')",
    "[style.--runs-width.px]": "width()",
  },
  templateUrl: "./runs-panel.html",
  styleUrl: "./runs-panel.css",
})
export class RunsPanel {
  protected readonly t = t;
  protected readonly state = inject(RunsState);
  private readonly clock = inject(Clock);
  private readonly storedWidth = signal<number | null>(loadWidth(WIDTH_KEY));

  protected readonly limits = computed<PanelWidthLimits>(() => {
    const viewport = typeof window === "undefined" ? 1280 : window.innerWidth;
    return { min: 260, max: Math.max(260, Math.min(640, Math.round(viewport * 0.45))) };
  });
  protected readonly width = computed(() => clampWidth(this.storedWidth() ?? DEFAULT_WIDTH, this.limits()));

  protected isCollapsed(key: RunGroupKey): boolean {
    return this.state.collapsed().has(key);
  }

  protected setWidth(width: number): void {
    this.storedWidth.set(clampWidth(width, this.limits()));
  }

  protected commitWidth(): void {
    saveWidth(WIDTH_KEY, this.storedWidth());
  }

  protected resetWidth(): void {
    this.storedWidth.set(null);
    saveWidth(WIDTH_KEY, null);
  }

  protected prIcon(pullRequest: SidebarPullRequest): string {
    return pullRequest.state === "merged" ? "lucideGitMerge" : "lucideGitPullRequest";
  }

  protected iconName(icon: string): string {
    switch (icon) {
      case "done":
        return "lucideCircleCheck";
      case "failed":
      case "cancelled":
        return "lucideCircleX";
      default:
        return "lucideCircleDashed";
    }
  }

  protected describe(schedule: SidebarSchedule): string {
    return describeSchedule(schedule.trigger, schedule.timezone);
  }

  protected until(iso: string): string {
    return untilText(iso, this.clock.now());
  }

  protected projectName(projectId: string): string {
    return this.state.projectName(projectId);
  }

  /** On mobile a click on an entry closes the drawer. */
  protected followed(): void {
    if (!this.state.docked()) {
      this.state.setOpen(false);
    }
  }
}
