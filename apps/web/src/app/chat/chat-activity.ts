import { computed, DestroyRef, inject, Injectable, signal } from "@angular/core";
import type { ChatActivity, ChatActivityState } from "@orca/protocol";
import { debounceTime, filter, type Subscription } from "rxjs";
import { ApiClient } from "../api/api-client";
import { AttentionSettings, effectiveState } from "../attention/attention-settings";
import { ProjectStream } from "../realtime/project-stream";

/** Delay with which events are collected before the status is reloaded. */
const RELOAD_DEBOUNCE_MS = 400;

/** Key of a chat: project and chat (`""` = main chat). */
export function chatKey(projectId: string, chatId: string | null): string {
  return `${projectId}/${chatId ?? ""}`;
}

/** Status of a project from its chats: asked takes precedence over working. */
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
 * What is going on in the projects and chats of the workspace (spinner or yellow dot in the sidebar). Reloads as soon
 * as the stream reports a job, a message or the chats for a watched project. `RunsState` subscribes to the projects
 * (sidebar "Runs").
 */
@Injectable({ providedIn: "root" })
export class ChatActivityStore {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private workspaceId: string | undefined;
  private request: Subscription | undefined;

  private readonly settings = inject(AttentionSettings);
  /** As the server reports it, with all reasons. */
  readonly raw = signal<readonly ChatActivity[]>([]);
  /** Under the person's settings (what counts as "waiting on you"); chats with nothing going on drop out. */
  readonly activity = computed<readonly ChatActivity[]>(() => {
    const settings = this.settings.value();
    return this.raw().flatMap((entry) => {
      const state = effectiveState(entry, settings);
      return state === undefined ? [] : [{ ...entry, state }];
    });
  });
  /** Chats waiting on you (yellow), for the tab title and notifications. */
  readonly attention = computed(() => this.activity().filter((entry) => entry.state === "attention"));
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

  /** Watches the workspace; a second call for the same one does not reload. */
  watch(workspaceId: string | undefined): void {
    if (workspaceId === this.workspaceId) {
      return;
    }
    this.workspaceId = workspaceId;
    this.raw.set([]);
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
          this.raw.set(response.activity);
        }
      },
      error: () => {
        // Without the status only the icons are missing; the next event reloads.
      },
    });
  }
}
