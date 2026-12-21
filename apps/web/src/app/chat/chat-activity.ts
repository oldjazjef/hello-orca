import { computed, DestroyRef, inject, Injectable, signal } from "@angular/core";
import type { AttentionReason, ChatActivity, ChatActivityState, KnowledgeReviewActivity } from "@orca/protocol";
import { debounceTime, filter, type Subscription } from "rxjs";
import { ApiClient } from "../api/api-client";
import { AttentionSettings, type AttentionSettingsValue, countedReasons, effectiveState } from "../attention/attention-settings";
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

/** What is going on in a project, for the overview: why it waits for you and whether work is happening. */
export interface ProjectStatus {
  /** Reasons that count under the settings, in a fixed order, without duplicates; empty if nothing waits for you. */
  readonly reasons: readonly AttentionReason[];
  /** How many chats of the project wait for you. */
  readonly attentionChats: number;
  /** Whether a job is open in any chat of the project. */
  readonly working: boolean;
}

const REASON_ORDER: readonly AttentionReason[] = ["question", "login", "plan", "approval", "conflict"];

/** Status of a project from the raw activity of its chats under the person's settings; `undefined` if nothing is going on. */
export function projectStatus(raw: readonly ChatActivity[], settings: AttentionSettingsValue, projectId: string): ProjectStatus | undefined {
  const reasons = new Set<AttentionReason>();
  let attentionChats = 0;
  let working = false;
  for (const entry of raw) {
    if (entry.projectId !== projectId) {
      continue;
    }
    const counted = countedReasons(entry.reasons, settings);
    if (counted.length > 0) {
      attentionChats += 1;
      counted.forEach((reason) => reasons.add(reason));
    }
    working ||= entry.working;
  }
  if (reasons.size === 0 && !working) {
    return undefined;
  }
  return { reasons: REASON_ORDER.filter((reason) => reasons.has(reason)), attentionChats, working };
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
  /** Proposed knowledge entries per project that count as "waiting on you" (as the server reports them). */
  private readonly knowledgeRaw = signal<readonly KnowledgeReviewActivity[]>([]);
  /** Number of knowledge proposals waiting for a review, per project (only projects with at least one). */
  readonly knowledgeReview = computed(() => new Map(this.knowledgeRaw().map((entry) => [entry.projectId, entry.count])));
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
  /** Status per project for the overview, under the person's settings. */
  readonly byProject = computed(() => {
    const raw = this.raw();
    const settings = this.settings.value();
    const ids = new Set(raw.map((entry) => entry.projectId));
    return new Map([...ids].flatMap((id) => {
      const status = projectStatus(raw, settings, id);
      return status === undefined ? [] : [[id, status] as const];
    }));
  });
  readonly byChat = computed(() => new Map(this.activity().map((entry) => [chatKey(entry.projectId, entry.chatId), entry.state])));

  constructor() {
    const events = this.stream.events
      .pipe(
        filter((event) => event.type === "jobUpdated" || event.type === "chatsChanged" || event.type === "knowledgeChanged" || event.type === "projectDeleted" || ((event.type === "messageCreated" || event.type === "messageUpdated") && event.message.planId !== null)),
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
    this.knowledgeRaw.set([]);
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
          this.knowledgeRaw.set(response.knowledgeReview);
        }
      },
      error: () => {
        // Without the status only the icons are missing; the next event reloads.
      },
    });
  }
}
