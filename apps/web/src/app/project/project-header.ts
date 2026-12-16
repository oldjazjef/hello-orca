import { ChangeDetectionStrategy, Component, input, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucidePanelRightOpen } from "@ng-icons/lucide";
import { t } from "../i18n/i18n";
import { RunnerStatus } from "../host/runner-status";
import { type TabItem, TabBar } from "../ui/tab-bar";

/** Header bar of the project page: "# Name", description, tabs (chat, jobs, settings) and runner status on the right. */
@Component({
  selector: "orca-project-header",
  imports: [TabBar, RunnerStatus, NgIcon],
  providers: [provideIcons({ lucidePanelRightOpen })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 data-testid="project-name"><span class="hash" aria-hidden="true">#</span> {{ name() }}</h1>
    @if (description() !== "") {
      <p class="description" [attr.title]="description()">{{ description() }}</p>
    }
    <orca-tab-bar variant="pills" [label]="t('project.header.tabsLabel')" [tabs]="tabs()" [active]="active()" (selected)="selected.emit($event)" />
    @if (active() === "chat" && boardAvailable()) {
      <button
        type="button"
        class="btn btn-sm board-toggle"
        [class.on]="boardOpen()"
        [attr.aria-pressed]="boardOpen()"
        [attr.title]="t('project.header.boardToggleTitle')"
        data-testid="board-side-toggle"
        (click)="toggleBoard.emit()"
      >
        <ng-icon name="lucidePanelRightOpen" aria-hidden="true" /> {{ t("project.header.board") }}
      </button>
    }
    <orca-runner-status class="runner" [workspaceId]="workspaceId()" [projectId]="projectId()" />
  `,
  styles: `
    :host {
      position: sticky;
      inset-block-start: 0;
      z-index: 10;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2) calc(var(--spacing) * 5);
      padding: calc(var(--spacing) * 2.5) calc(var(--spacing) * 6);
      border-block-end: var(--border-width) solid var(--border);
      background: var(--card);
    }
    h1 {
      font-size: var(--text-xl);
    }
    .hash {
      color: var(--muted-foreground);
    }
    .description {
      min-inline-size: 0;
      max-inline-size: 28rem;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--muted-foreground);
    }
    .runner {
      margin-inline-start: auto;
    }
    .board-toggle {
      margin-inline-start: auto;
    }
    .board-toggle + .runner {
      margin-inline-start: 0;
    }
    .board-toggle.on {
      background: var(--accent);
      color: var(--accent-foreground);
    }
    @media (max-width: 48rem) {
      :host {
        padding-inline: calc(var(--spacing) * 3);
        gap: calc(var(--spacing) * 1) calc(var(--spacing) * 3);
      }
      .description {
        display: none;
      }
    }
  `,
})
export class ProjectHeader {
  protected readonly t = t;
  readonly name = input.required<string>();
  readonly description = input("");
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly tabs = input.required<readonly TabItem[]>();
  readonly active = input.required<string>();
  readonly selected = output<string>();
  /** Board is open as a side panel next to the chat. */
  readonly boardOpen = input(false);
  /** The "Board" plugin is enabled in the project. */
  readonly boardAvailable = input(true);
  readonly toggleBoard = output();
}
