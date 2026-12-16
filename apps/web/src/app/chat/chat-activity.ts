import { computed, DestroyRef, inject, Injectable, signal } from "@angular/core";
import type { ChatActivity, ChatActivityState } from "@orca/protocol";
import { debounceTime, filter, type Subscription } from "rxjs";
import { ApiClient } from "../api/api-client";
import { ProjectStream } from "../realtime/project-stream";

/** Verzögerung, mit der Ereignisse gesammelt werden, bevor der Status neu geladen wird. */
const RELOAD_DEBOUNCE_MS = 400;

/** Schlüssel eines Chats: Projekt und Chat (`""` = Hauptchat). */
export function chatKey(projectId: string, chatId: string | null): string {
  return `${projectId}/${chatId ?? ""}`;
}

/** Status eines Projekts aus seinen Chats: gefragt geht vor gearbeitet. */
export function projectActivity(activity: readonly ChatActivity[], projectId: string): ChatActivityState | undefined {
  let state: ChatActivityState | undefined;
  for (const entry of activity) {
    if (entry.projectId === projectId && (state === undefined || entry.state === "attention")) {
      state = entry.state;
    }
  }
  return state;
}

/**
 * Was in den Projekten und Chats des Workspaces los ist (Spinner bzw. gelber Punkt in der Seitenleiste). Lädt neu,
 * sobald der Stream für ein beobachtetes Projekt einen Job, eine Nachricht oder die Chats meldet. Die Projekte
 * abonniert der Bereich «Aktiv» der Seitenleiste.
 */
@Injectable({ providedIn: "root" })
export class ChatActivityStore {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private workspaceId: string | undefined;
  private request: Subscription | undefined;

  readonly activity = signal<readonly ChatActivity[]>([]);
  readonly byChat = computed(() => new Map(this.activity().map((entry) => [chatKey(entry.projectId, entry.chatId), entry.state])));

  constructor() {
    const events = this.stream.events
      .pipe(
        filter((event) => event.type === "jobUpdated" || event.type === "chatsChanged" || event.type === "projectDeleted" || ((event.type === "messageCreated" || event.type === "messageUpdated") && event.message.planId !== null)),
        debounceTime(RELOAD_DEBOUNCE_MS),
      )
      .subscribe(() => {
        this.reload();
      });
    inject(DestroyRef).onDestroy(() => {
      events.unsubscribe();
      this.request?.unsubscribe();
    });
  }

  /** Beobachtet den Workspace; ein zweiter Aufruf für denselben lädt nicht erneut. */
  watch(workspaceId: string | undefined): void {
    if (workspaceId === this.workspaceId) {
      return;
    }
    this.workspaceId = workspaceId;
    this.activity.set([]);
    this.reload();
  }

  private reload(): void {
    const workspaceId = this.workspaceId;
    if (workspaceId === undefined) {
      return;
    }
    this.request?.unsubscribe();
    this.request = this.api.getChatActivity(workspaceId).subscribe({
      next: (response) => {
        if (this.workspaceId === workspaceId) {
          this.activity.set(response.activity);
        }
      },
      error: () => {
        // Ohne Status fehlen nur die Symbole; das nächste Ereignis lädt erneut.
      },
    });
  }
}
