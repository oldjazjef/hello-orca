import { inject, Injectable, signal } from "@angular/core";
import type { WorkspaceSummary } from "@orca/protocol";
import { ApiClient } from "../api/api-client";

/** Die Workspaces des angemeldeten Benutzers, für den Workspace-Wechsler in der Kopfzeile (FR-WS-05). */
@Injectable({ providedIn: "root" })
export class WorkspaceState {
  private readonly api = inject(ApiClient);
  private readonly workspacesSignal = signal<readonly WorkspaceSummary[]>([]);

  readonly workspaces = this.workspacesSignal.asReadonly();

  load(): void {
    this.api.getWorkspaces().subscribe({
      next: (response) => {
        this.workspacesSignal.set(response.workspaces);
      },
      error: () => {
        // Die Kopfzeile bleibt dann leer; Seiten zeigen ihre eigenen Fehler.
      },
    });
  }

  add(workspace: WorkspaceSummary): void {
    this.workspacesSignal.update((current) => [...current, workspace].sort((a, b) => a.name.localeCompare(b.name, "de")));
  }

  clear(): void {
    this.workspacesSignal.set([]);
  }
}

const WORKSPACE_URL = /^\/w\/([^/?#]+)/;

/** Die Workspace-ID aus einer URL wie `/w/<id>/projects`, sonst `undefined`. */
export function workspaceIdFromUrl(url: string): string | undefined {
  return WORKSPACE_URL.exec(url)?.[1];
}
