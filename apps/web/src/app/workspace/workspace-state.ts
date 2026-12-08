import { DOCUMENT } from "@angular/common";
import { inject, Injectable, signal } from "@angular/core";
import type { Host, Project, WorkspaceSummary } from "@orca/protocol";
import { catchError, forkJoin, of, type Subscription } from "rxjs";
import { ApiClient } from "../api/api-client";

const LAST_WORKSPACE_KEY = "orca.lastWorkspace";

/** Projekte und Hosts des Workspaces, der gerade offen ist (für die Seitenleiste und die Übersicht). */
export type WorkspaceContext =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly workspaceId: string }
  | { readonly kind: "error"; readonly workspaceId: string }
  | { readonly kind: "loaded"; readonly workspaceId: string; readonly projects: readonly Project[]; readonly hosts: readonly Host[] };

/** Die Workspaces des angemeldeten Benutzers (Wechsler, FR-WS-05) und die Projekte und Hosts des offenen Workspaces. */
@Injectable({ providedIn: "root" })
export class WorkspaceState {
  private readonly api = inject(ApiClient);
  private readonly document = inject(DOCUMENT);
  private readonly workspacesSignal = signal<readonly WorkspaceSummary[]>([]);
  private readonly loadedSignal = signal(false);
  private readonly contextSignal = signal<WorkspaceContext>({ kind: "idle" });
  private contextRequest: Subscription | undefined;

  readonly workspaces = this.workspacesSignal.asReadonly();
  /** `true`, sobald die Workspace-Liste einmal geladen wurde (leer heisst dann wirklich «keiner»). */
  readonly loaded = this.loadedSignal.asReadonly();
  readonly context = this.contextSignal.asReadonly();

  load(): void {
    this.api.getWorkspaces().subscribe({
      next: (response) => {
        this.workspacesSignal.set(response.workspaces);
        this.loadedSignal.set(true);
      },
      error: () => {
        // Die Seitenleiste bleibt dann leer; Seiten zeigen ihre eigenen Fehler.
      },
    });
  }

  add(workspace: WorkspaceSummary): void {
    this.workspacesSignal.update((current) => [...current, workspace].sort((a, b) => a.name.localeCompare(b.name, "de")));
  }

  clear(): void {
    this.contextRequest?.unsubscribe();
    this.workspacesSignal.set([]);
    this.loadedSignal.set(false);
    this.contextSignal.set({ kind: "idle" });
  }

  /** Lädt Projekte und Hosts, ausser sie sind für diesen Workspace schon da (ausser `force`). */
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

  /** Aktualisiert nur die Hosts (Statuspunkte in der Seitenleiste), ohne den Ladezustand zu zeigen. */
  refreshHosts(workspaceId: string): void {
    this.api.listHosts(workspaceId).subscribe({
      next: (list) => {
        this.setHosts(workspaceId, list.hosts);
      },
      error: () => {
        // Der nächste Abruf versucht es erneut.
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

  /** Nimmt ein gelöschtes Projekt aus Seitenleiste und Übersicht. */
  removeProject(workspaceId: string, projectId: string): void {
    this.contextSignal.update((current) =>
      current.kind === "loaded" && current.workspaceId === workspaceId
        ? { ...current, projects: current.projects.filter((project) => project.id !== projectId) }
        : current,
    );
  }

  /** Der zuletzt geöffnete Workspace (für die Startseite und die Seitenleiste ausserhalb eines Workspaces). */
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
      // Ohne Speicher gibt es einfach keinen «zuletzt verwendet»-Workspace.
    }
  }

  /** Das Ziel der Startseite: zuletzt verwendeter Workspace, falls noch Mitglied, sonst der erste. */
  startWorkspace(): WorkspaceSummary | undefined {
    const list = this.workspacesSignal();
    const last = this.lastWorkspaceId();
    return list.find((workspace) => workspace.id === last) ?? list[0];
  }
}

function sortProjects(projects: readonly Project[]): Project[] {
  return [...projects].sort((a, b) => a.name.localeCompare(b.name, "de"));
}

const WORKSPACE_URL = /^\/w\/([^/?#]+)/;

/** Die Workspace-ID aus einer URL wie `/w/<id>/projects`, sonst `undefined`. */
export function workspaceIdFromUrl(url: string): string | undefined {
  return WORKSPACE_URL.exec(url)?.[1];
}

const PROJECT_URL = /^\/w\/[^/?#]+\/p\/([^/?#]+)/;

/** Die Projekt-ID aus einer URL wie `/w/<id>/p/<projectId>?tab=chat`, sonst `undefined`. */
export function projectIdFromUrl(url: string): string | undefined {
  return PROJECT_URL.exec(url)?.[1];
}
