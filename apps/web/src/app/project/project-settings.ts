import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";
import { RouterLink } from "@angular/router";
import type { Repository } from "@orca/protocol";
import { RunnerSection } from "../host/runner-section";
import { ProjectTeamsSection } from "../teams/project-teams-section";
import { CoordinatorSettingsSection } from "./coordinator-settings-section";
import { HarnessEditor } from "../harness/harness-editor";
import { DeleteProjectSection } from "./delete-project-section";
import { MergeSettingsSection } from "./merge-settings-section";
import { type SettingsSection, visibleSections } from "./project-location";
import { RepositoriesSection } from "./repositories-section";

/**
 * Einstellungen eines Projekts: links die Unternavigation, rechts genau ein Abschnitt. Der Abschnitt steht in der
 * URL (`?tab=settings&section=…`). Merge, Koordinator und Löschen sehen nur Owner und Admins.
 */
@Component({
  selector: "orca-project-settings",
  imports: [RouterLink, ProjectTeamsSection, RepositoriesSection, RunnerSection, MergeSettingsSection, CoordinatorSettingsSection, HarnessEditor, DeleteProjectSection],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="snav" aria-label="Einstellungen">
      <ul>
        @for (entry of sections(); track entry.id) {
          <li>
            <a
              class="item"
              routerLink="."
              [queryParams]="{ tab: 'settings', section: entry.id }"
              queryParamsHandling="merge"
              [attr.aria-current]="entry.id === section() ? 'page' : null"
              [attr.data-testid]="'settings-nav-' + entry.id"
            >{{ entry.label }}</a>
          </li>
        }
      </ul>
    </nav>
    <div class="content" [attr.data-testid]="'settings-section-' + section()">
      @switch (section()) {
        @case ("teams") {
          <orca-project-teams [workspaceId]="workspaceId()" [projectId]="projectId()" />
        }
        @case ("repositories") {
          <orca-repositories-section [workspaceId]="workspaceId()" [projectId]="projectId()" [initial]="repositories()" [canManage]="canAdmin()" />
        }
        @case ("runner") {
          <orca-runner-section [workspaceId]="workspaceId()" [projectId]="projectId()" />
        }
        @case ("merge") {
          <orca-merge-settings [workspaceId]="workspaceId()" [projectId]="projectId()" />
        }
        @case ("coordinator") {
          <orca-coordinator-settings [workspaceId]="workspaceId()" [projectId]="projectId()" />
        }
        @case ("harness") {
          <orca-harness-editor [workspaceId]="workspaceId()" [projectId]="projectId()" />
        }
        @case ("delete") {
          <orca-delete-project [workspaceId]="workspaceId()" [projectId]="projectId()" [projectName]="projectName()" />
        }
      }
    </div>
  `,
  styles: `
    :host {
      display: flex;
      min-block-size: 0;
      block-size: 100%;
    }
    .snav {
      flex: none;
      inline-size: 15rem;
      padding: calc(var(--spacing) * 4) calc(var(--spacing) * 3);
      border-inline-end: var(--border-width) solid var(--border);
      background: var(--card);
      overflow-y: auto;
    }
    ul {
      display: grid;
      gap: calc(var(--spacing) * 1);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .item {
      display: block;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
      color: var(--muted-foreground);
      font-weight: 500;
    }
    .item:hover {
      background: var(--muted);
      color: var(--foreground);
      text-decoration: none;
    }
    .item[aria-current="page"] {
      background: var(--accent);
      color: var(--accent-foreground);
      font-weight: 600;
    }
    .content {
      flex: 1;
      min-inline-size: 0;
      overflow-y: auto;
      padding: calc(var(--spacing) * 6);
    }
    .content > * {
      display: block;
      max-inline-size: 60rem;
    }
    @media (max-width: 48rem) {
      :host {
        flex-direction: column;
      }
      .snav {
        inline-size: auto;
        padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
        border-inline-end: 0;
        border-block-end: var(--border-width) solid var(--border);
        overflow-x: auto;
        overflow-y: visible;
      }
      ul {
        display: flex;
        white-space: nowrap;
      }
      .content {
        padding: calc(var(--spacing) * 4) calc(var(--spacing) * 3);
      }
    }
  `,
})
export class ProjectSettings {
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly projectName = input("");
  readonly repositories = input<readonly Repository[]>([]);
  readonly section = input.required<SettingsSection>();
  readonly canAdmin = input(true);

  protected readonly sections = computed(() => visibleSections(this.canAdmin()));
}
