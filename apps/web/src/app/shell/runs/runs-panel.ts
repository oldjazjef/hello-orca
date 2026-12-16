import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { RouterLink } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideChevronDown, lucideChevronRight, lucideCircleCheck, lucideCircleDashed, lucideCircleX, lucideGitMerge, lucideGitPullRequest, lucideSparkles, lucideX } from "@ng-icons/lucide";
import type { SidebarPullRequest } from "@orca/protocol";
import { clampWidth, loadWidth, type PanelWidthLimits, saveWidth } from "../../ui/panel-width";
import { ResizeHandle } from "../../ui/resize-handle";
import type { RunGroupKey } from "./runs";
import { RunsState } from "./runs-state";

const WIDTH_KEY = "runs";
const DEFAULT_WIDTH = 320;

/**
 * Seitenleiste «Läufe» am rechten Rand, wie in Claude: alle Jobs und Koordinator-Läufe des Workspaces in den Gruppen
 * Aktiv, Inaktiv und Gelöst (einklappbar). Jeder Eintrag zeigt Titel, Projekt und Agent, eine Zeile Stand, Zeit und die
 * Pull Requests; ein Klick öffnet den Job-Thread. Die Breite lässt sich am linken Rand ziehen.
 */
@Component({
  selector: "orca-runs-panel",
  imports: [RouterLink, NgIcon, ResizeHandle],
  providers: [
    provideIcons({ lucideChevronDown, lucideChevronRight, lucideCircleCheck, lucideCircleDashed, lucideCircleX, lucideGitMerge, lucideGitPullRequest, lucideSparkles, lucideX }),
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: "complementary",
    "aria-label": "Läufe",
    "data-testid": "runs-panel",
    "[style.--runs-width.px]": "width()",
  },
  templateUrl: "./runs-panel.html",
  styleUrl: "./runs-panel.css",
})
export class RunsPanel {
  protected readonly state = inject(RunsState);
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

  /** Auf Mobil schliesst ein Klick auf einen Eintrag das Schubfach. */
  protected followed(): void {
    if (!this.state.docked()) {
      this.state.setOpen(false);
    }
  }
}
