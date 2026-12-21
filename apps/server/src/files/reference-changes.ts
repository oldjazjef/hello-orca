import { Injectable } from "@nestjs/common";

/**
 * Tells other modules in this process that something under `references/` in a project's Files changed (a sheet was
 * saved by a human or an agent, a reference was deleted). The knowledge base listens to keep its entries in sync.
 */
@Injectable()
export class ReferenceChanges {
  private readonly listeners = new Set<(projectId: string) => void>();

  /** Registers a listener; the return value removes it again. */
  subscribe(listener: (projectId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  notify(projectId: string): void {
    for (const listener of this.listeners) {
      listener(projectId);
    }
  }
}
