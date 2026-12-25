import { DOCUMENT } from "@angular/common";
import { inject, Injectable, signal } from "@angular/core";
import type { Host, Project, WorkspaceSummary } from "@orca/protocol";
import { catchError, forkJoin, of, type Subscription } from "rxjs";
import { ApiClient } from "../api/api-client";
import { formatLocale } from "../i18n/i18n";

const LAST_WORKSPACE_KEY = "orca.lastWorkspace";

/** Projects and hosts of the workspace that is currently open (for the sidebar and the overview). */
export type WorkspaceContext =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly workspaceId: string }
  | { readonly kind: "error"; readonly workspaceId: string }
  | { readonly kind: "loaded"; readonly workspaceId: string; readonly projects: readonly Project[]; readonly hosts: readonly Host[] };

/** The signed-in user's workspaces (switcher, FR-WS-05) and the projects and hosts of the open workspace. */
@Injectable({ providedIn: "root" })
export class WorkspaceState {
  private readonly api = inject(ApiClient);
  private readonly document = inject(DOCUMENT);
  private readonly workspacesSignal = signal<readonly WorkspaceSummary[]>([]);
  private readonly loadedSignal = signal(false);
  private readonly contextSignal = signal<WorkspaceContext>({ kind: "idle" });
  private contextRequest: Subscription | undefined;

  readonly workspaces = this.workspacesSignal.asReadonly();
  /** `true` once the workspace list has been loaded (an empty list then really means "none"). */
  readonly loaded = this.loadedSignal.asReadonly();
  readonly context = this.contextSignal.asReadonly();

  load(): void {
    this.api.getWorkspaces().subscribe({
      next: (response) => {
        this.workspacesSignal.set(response.workspaces);
        this.loadedSignal.set(true);
      },
      error: () => {
        // The sidebar stays empty; pages show their own errors.
      },
    });
  }

  add(workspace: WorkspaceSummary): void {
    this.workspacesSignal.update((current) => [...current, workspace].sort((a, b) => a.name.localeCompare(b.name, formatLocale())));
  }

  clear(): void {
    this.contextRequest?.unsubscribe();
    this.workspacesSignal.set([]);
    this.loadedSignal.set(false);
    this.contextSignal.set({ kind: "idle" });
  }

  /** Loads projects and hosts unless they are already there for this workspace (unless `force`). */
  loadContext(workspaceId: string, force = false): void {
    const current = this.contextSignal();
    if (!force && current.kind !== "idle" && current.kind !== "error" && current.workspaceId === workspaceId) {
      return;
    }
    this.contextRequest?.unsubscribe();
    if (current.kind !== "loaded" || current.workspaceId !== workspaceId) {
      this.contextSignal.set({ kind: "loading", workspaceId });
    }
    this.contextRequest = forkJoin([this.api.listProjects(workspaceId), this.api.listHosts(workspaceId)])
      .pipe(catchError(() => of(undefined)))
      .subscribe((result) => {
        this.contextSignal.set(
          result === undefined
            ? { kind: "error", workspaceId }
            : { kind: "loaded", workspaceId, projects: sortProjects(result[0].projects), hosts: result[1].hosts },
        );
      });
  }

  /** Refreshes only the hosts (status dots in the sidebar) without showing a loading state. */
  refreshHosts(workspaceId: string): void {
    this.api.listHosts(workspaceId).subscribe({
      next: (list) => {
        this.setHosts(workspaceId, list.hosts);
      },
      error: () => {
        // The next poll tries again.
      },
    });
  }

  setHosts(workspaceId: string, hosts: readonly Host[]): void {
    this.contextSignal.update((current) =>
      current.kind === "loaded" && current.workspaceId === workspaceId ? { ...current, hosts } : current,
    );
  }

  addProject(project: Project): void {
    this.contextSignal.update((current) =>
      current.kind === "loaded" && current.workspaceId === project.workspaceId
        ? { ...current, projects: sortProjects([project, ...current.projects]) }
        : current,
    );
  }

  /** Takes over a changed project (new name, description) in the sidebar and the overview. */
  updateProject(project: Project): void {
    this.contextSignal.update((current) =>
      current.kind === "loaded" && current.workspaceId === project.workspaceId
        ? { ...current, projects: sortProjects(current.projects.map((entry) => (entry.id === project.id ? project : entry))) }
        : current,
    );
  }

  /** Removes a deleted project from the sidebar and the overview. */
  removeProject(workspaceId: string, projectId: string): void {
    this.contextSignal.update((current) =>
      current.kind === "loaded" && current.workspaceId === workspaceId
        ? { ...current, projects: current.projects.filter((project) => project.id !== projectId) }
        : current,
    );
  }

  /** The workspace opened last (for the start page and the sidebar outside a workspace). */
  lastWorkspaceId(): string | undefined {
    try {
      return this.document.defaultView?.localStorage.getItem(LAST_WORKSPACE_KEY) ?? undefined;
    } catch {
      return undefined;
    }
  }

  rememberWorkspace(workspaceId: string): void {
    try {
      this.document.defaultView?.localStorage.setItem(LAST_WORKSPACE_KEY, workspaceId);
    } catch {
      // Without storage there is simply no "last used" workspace.
    }
  }

  /** Target of the start page: the last used workspace if still a member, otherwise the first. */
  startWorkspace(): WorkspaceSummary | undefined {
    const list = this.workspacesSignal();
    const last = this.lastWorkspaceId();
    return list.find((workspace) => workspace.id === last) ?? list[0];
  }
}

function sortProjects(projects: readonly Project[]): Project[] {
  return [...projects].sort((a, b) => a.name.localeCompare(b.name, formatLocale()));
}

const WORKSPACE_URL = /^\/w\/([^/?#]+)/;

/** The workspace ID from a URL like `/w/<id>/projects`, otherwise `undefined`. */
export function workspaceIdFromUrl(url: string): string | undefined {
  return WORKSPACE_URL.exec(url)?.[1];
}

const PROJECT_URL = /^\/w\/[^/?#]+\/p\/([^/?#]+)/;

/** The project ID from a URL like `/w/<id>/p/<projectId>?tab=chat`, otherwise `undefined`. */
export function projectIdFromUrl(url: string): string | undefined {
  return PROJECT_URL.exec(url)?.[1];
}
