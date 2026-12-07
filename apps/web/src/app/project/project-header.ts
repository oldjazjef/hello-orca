import { ChangeDetectionStrategy, Component, input, output } from "@angular/core";
import { RunnerStatus } from "../host/runner-status";
import { type TabItem, TabBar } from "../ui/tab-bar";

/** Kopfleiste der Projektseite: «# Name», Beschreibung, Reiter (Chat, Jobs, Einstellungen) und Runner-Status rechts. */
@Component({
  selector: "orca-project-header",
  imports: [TabBar, RunnerStatus],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h1 data-testid="project-name"><span class="hash" aria-hidden="true">#</span> {{ name() }}</h1>
    @if (description() !== "") {
      <p class="description" [attr.title]="description()">{{ description() }}</p>
    }
    <orca-tab-bar variant="pills" label="Projektbereiche" [tabs]="tabs()" [active]="active()" (selected)="selected.emit($event)" />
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
  readonly name = input.required<string>();
  readonly description = input("");
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly tabs = input.required<readonly TabItem[]>();
  readonly active = input.required<string>();
  readonly selected = output<string>();
}
