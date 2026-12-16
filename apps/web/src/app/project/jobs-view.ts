import { ChangeDetectionStrategy, Component, input, signal } from "@angular/core";
import { t } from "../i18n/i18n";
import { JobGraph } from "./job-graph";
import { JobsList } from "./jobs-list";
import { ScheduleStrip } from "../schedules/schedule-strip";

/** View in the "Jobs" tab: flow graph or table. */
export type JobsViewMode = "graph" | "list";

const STORAGE_KEY = "orca.jobs.view";

/** The last chosen view; without storage or a value, the flow. */
export function storedJobsView(storage: Pick<Storage, "getItem"> | undefined): JobsViewMode {
  try {
    return storage?.getItem(STORAGE_KEY) === "list" ? "list" : "graph";
  } catch {
    return "graph";
  }
}

function browserStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

/** "Jobs" tab: upcoming recurring jobs and the flow/list switch on top, the chosen view below. The choice stays in the browser. */
@Component({
  selector: "orca-jobs-view",
  imports: [JobGraph, JobsList, ScheduleStrip],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (workspaceId() !== "" && projectId() !== "") {
      <orca-schedule-strip [workspaceId]="workspaceId()" [projectId]="projectId()" />
    }
    <div class="toolbar">
      <div class="switch" role="radiogroup" [attr.aria-label]="t('project.jobsView.label')">
        <button type="button" role="radio" [attr.aria-checked]="mode() === 'graph'" [class.on]="mode() === 'graph'" (click)="select('graph')" data-testid="jobs-view-graph">
          {{ t("project.jobsView.graph") }}
        </button>
        <button type="button" role="radio" [attr.aria-checked]="mode() === 'list'" [class.on]="mode() === 'list'" (click)="select('list')" data-testid="jobs-view-list">
          {{ t("project.jobsView.list") }}
        </button>
      </div>
    </div>
    @if (mode() === "graph") {
      <orca-job-graph />
    } @else {
      <orca-jobs-list />
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 4);
    }
    .toolbar {
      display: flex;
      justify-content: flex-end;
    }
    .switch {
      display: inline-flex;
      padding: 0.1875rem;
      border-radius: var(--control-radius);
      background: var(--muted);
      border: var(--border-width) solid var(--border);
    }
    .switch button {
      min-block-size: 2rem;
      padding: 0 calc(var(--spacing) * 3.5);
      border: 0;
      border-radius: calc(var(--control-radius) - 0.125rem);
      background: none;
      color: var(--muted-foreground);
      font: inherit;
      font-size: var(--text-sm);
      font-weight: 600;
      cursor: pointer;
    }
    .switch button.on {
      background: var(--card);
      color: var(--foreground);
      box-shadow: var(--shadow-xs);
    }
    .switch button:focus-visible {
      outline: var(--focus-width) solid var(--ring);
      outline-offset: var(--focus-offset);
    }
  `,
})
export class JobsView {
  protected readonly t = t;
  readonly workspaceId = input("");
  readonly projectId = input("");
  protected readonly mode = signal<JobsViewMode>(storedJobsView(browserStorage()));

  protected select(mode: JobsViewMode): void {
    this.mode.set(mode);
    try {
      browserStorage()?.setItem(STORAGE_KEY, mode);
    } catch {
      // Without storage the choice lasts until the next reload.
    }
  }
}
