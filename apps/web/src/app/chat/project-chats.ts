import { DestroyRef, inject, Injectable, signal } from "@angular/core";
import type { ProjectChat } from "@orca/protocol";
import { filter, type Observable, type Subscription, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { ProjectStream } from "../realtime/project-stream";

/** Projekt, dessen Chats gerade geladen sind. */
interface ChatsScope {
  readonly workspaceId: string;
  readonly projectId: string;
}

/**
 * Die eigenen Chats des Projekts, das gerade offen ist: für die Seitenleiste und die Kopfzeile des Chats. Lädt neu,
 * wenn der Server `chatsChanged` meldet (neu, umbenannt, archiviert, neue Nachricht).
 */
@Injectable({ providedIn: "root" })
export class ProjectChats {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private scope: ChatsScope | undefined;
  private release: (() => void) | undefined;
  private events: Subscription | undefined;

  readonly chats = signal<readonly ProjectChat[]>([]);
  readonly projectId = signal<string | null>(null);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.stop();
    });
  }

  /** Beobachtet die Chats eines Projekts; ein Aufruf für dasselbe Projekt lädt nur neu. `null` beendet die Beobachtung. */
  watch(workspaceId: string, projectId: string | null): void {
    if (projectId === null) {
      this.stop();
      return;
    }
    if (this.scope?.projectId === projectId) {
      return;
    }
    this.stop();
    this.scope = { workspaceId, projectId };
    this.projectId.set(projectId);
    this.release = this.stream.follow(projectId);
    this.events = this.stream.events.pipe(filter((event) => event.type === "chatsChanged" && event.projectId === projectId)).subscribe(() => {
      this.reload();
    });
    this.reload();
  }

  /** Neuer, leerer Chat in einem Projekt (auch einem, das gerade nicht offen ist). */
  create(workspaceId: string, projectId: string): Observable<ProjectChat> {
    return this.api.createChat(workspaceId, projectId, {}).pipe(tap((chat) => {
        this.upsert(chat);
      }));
  }

  /** Fork ab einer Nachricht des Chats `chatId` (`null` = Hauptchat). */
  fork(chatId: string | null, messageId: string): Observable<ProjectChat> | undefined {
    const scope = this.scope;
    return scope === undefined
      ? undefined
      : this.api.createChat(scope.workspaceId, scope.projectId, { forkFrom: { chatId, messageId } }).pipe(tap((chat) => {
        this.upsert(chat);
      }));
  }

  /** Löscht einen Chat des offenen Projekts samt Verlauf. */
  remove(chatId: string): Observable<void> | undefined {
    const scope = this.scope;
    return scope === undefined
      ? undefined
      : this.api.deleteChat(scope.workspaceId, scope.projectId, chatId).pipe(
          tap(() => {
            this.chats.update((current) => current.filter((chat) => chat.id !== chatId));
          }),
        );
  }

  rename(chatId: string, title: string): Observable<ProjectChat> | undefined {
    const scope = this.scope;
    return scope === undefined ? undefined : this.api.updateChat(scope.workspaceId, scope.projectId, chatId, { title }).pipe(tap((chat) => {
        this.upsert(chat);
      }));
  }

  archive(chatId: string): Observable<ProjectChat> | undefined {
    const scope = this.scope;
    return scope === undefined
      ? undefined
      : this.api.updateChat(scope.workspaceId, scope.projectId, chatId, { archived: true }).pipe(
          tap(() => {
            this.chats.update((current) => current.filter((chat) => chat.id !== chatId));
          }),
        );
  }

  private reload(): void {
    const scope = this.scope;
    if (scope === undefined) {
      return;
    }
    this.api.listChats(scope.workspaceId, scope.projectId).subscribe({
      next: (response) => {
        if (this.scope?.projectId === scope.projectId) {
          this.chats.set(response.chats);
        }
      },
      error: () => {
        // Ohne Liste bleibt der Hauptchat erreichbar; das nächste Ereignis lädt erneut.
      },
    });
  }

  private upsert(chat: ProjectChat): void {
    if (chat.projectId !== this.scope?.projectId) {
      return;
    }
    this.chats.update((current) => [chat, ...current.filter((existing) => existing.id !== chat.id)].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt)));
  }

  private stop(): void {
    this.events?.unsubscribe();
    this.events = undefined;
    this.release?.();
    this.release = undefined;
    this.scope = undefined;
    this.projectId.set(null);
    this.chats.set([]);
  }
}
