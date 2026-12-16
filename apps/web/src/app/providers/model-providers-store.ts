import { inject, Injectable, type Signal, signal, type WritableSignal } from "@angular/core";
import type { ModelProvider } from "@orca/protocol";
import { ApiClient } from "../api/api-client";

/**
 * The model providers per workspace for the agent forms (FR-PROV-04). Loaded once per workspace and refreshed after
 * changes on the providers page; a failed load leaves the list empty (the forms then only offer the host login).
 */
@Injectable({ providedIn: "root" })
export class ModelProvidersStore {
  private readonly api = inject(ApiClient);
  private readonly lists = new Map<string, WritableSignal<readonly ModelProvider[]>>();

  /** The providers of a workspace; starts loading on first use. */
  providers(workspaceId: string): Signal<readonly ModelProvider[]> {
    let list = this.lists.get(workspaceId);
    if (list === undefined) {
      list = signal<readonly ModelProvider[]>([]);
      this.lists.set(workspaceId, list);
      this.refresh(workspaceId);
    }
    return list.asReadonly();
  }

  /** Loads the list again (after creating, changing or deleting a provider). */
  refresh(workspaceId: string): void {
    this.api.listModelProviders(workspaceId).subscribe({
      next: (response) => {
        this.set(workspaceId, response.providers);
      },
      error: () => {
        // Keep the previous list; the providers page shows its own error.
      },
    });
  }

  /** Takes over a list that was already loaded (providers page). */
  set(workspaceId: string, providers: readonly ModelProvider[]): void {
    const list = this.lists.get(workspaceId);
    if (list === undefined) {
      this.lists.set(workspaceId, signal(providers));
    } else {
      list.set(providers);
    }
  }
}
