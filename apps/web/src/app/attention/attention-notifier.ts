import { DOCUMENT } from "@angular/common";
import { DestroyRef, effect, inject, Injectable, untracked } from "@angular/core";
import type { AttentionReason, ChatActivity } from "@orca/protocol";
import { ChatActivityStore, chatKey } from "../chat/chat-activity";
import { t } from "../i18n/i18n";
import { WorkspaceState } from "../workspace/workspace-state";
import { AttentionSettings, countedReasons } from "./attention-settings";

/** Permission of the browser for system notifications; `unsupported` without the Notification API. */
export type NotifyPermission = NotificationPermission | "unsupported";

/** Keys of chat and reason that are new compared to before (what to notify about). */
export function newAttention(before: ReadonlySet<string>, now: readonly ChatActivity[], counted: (entry: ChatActivity) => readonly AttentionReason[]): { entry: ChatActivity; reason: AttentionReason }[] {
  const fresh: { entry: ChatActivity; reason: AttentionReason }[] = [];
  for (const entry of now) {
    for (const reason of counted(entry)) {
      if (!before.has(`${chatKey(entry.projectId, entry.chatId)}#${reason}`)) {
        fresh.push({ entry, reason });
      }
    }
  }
  return fresh;
}

/**
 * System notification (setting «System notification», off by default) when something new waits on you while the tab is in
 * the background. The first load of a workspace only remembers what is already waiting, so opening hello-orca does not
 * notify about old things.
 */
@Injectable({ providedIn: "root" })
export class AttentionNotifier {
  private readonly window = inject(DOCUMENT).defaultView;
  private readonly document = inject(DOCUMENT);
  private readonly settings = inject(AttentionSettings);
  private readonly activity = inject(ChatActivityStore);
  private readonly workspace = inject(WorkspaceState);
  private known: Set<string> | undefined;
  private shown: Notification[] = [];

  constructor() {
    effect(() => {
      const raw = this.activity.raw();
      const settings = this.settings.value();
      untracked(() => {
        const counted = (entry: ChatActivity) => countedReasons(entry.reasons, settings);
        const keys = new Set(raw.flatMap((entry) => counted(entry).map((reason) => `${chatKey(entry.projectId, entry.chatId)}#${reason}`)));
        const before = this.known;
        this.known = keys;
        if (before === undefined || !settings.notify || this.permission() !== "granted" || this.document.visibilityState === "visible") {
          return;
        }
        const fresh = newAttention(before, raw, counted);
        if (fresh.length > 0) {
          this.notify(fresh, keys.size);
        }
      });
    });
    // Back in the tab: the notifications have done their job.
    const onVisible = () => {
      if (this.document.visibilityState === "visible") {
        this.closeShown();
      }
    };
    this.document.addEventListener("visibilitychange", onVisible);
    inject(DestroyRef).onDestroy(() => {
      this.document.removeEventListener("visibilitychange", onVisible);
    });
  }

  permission(): NotifyPermission {
    const api = this.api();
    return api === undefined ? "unsupported" : api.permission;
  }

  /** Asks the browser for permission (only from a click); returns the result. */
  async requestPermission(): Promise<NotifyPermission> {
    const api = this.api();
    if (api === undefined) {
      return "unsupported";
    }
    return api.permission === "default" ? api.requestPermission() : api.permission;
  }

  private notify(fresh: readonly { entry: ChatActivity; reason: AttentionReason }[], total: number): void {
    const api = this.api();
    const first = fresh[0];
    if (api === undefined || first === undefined) {
      return;
    }
    const context = this.workspace.context();
    const project = context.kind === "loaded" ? (context.projects.find((entry) => entry.id === first.entry.projectId)?.name ?? "hello-orca") : "hello-orca";
    const title = total === 1 ? t("shell.notification.titleOne") : t("shell.notification.titleMany", { count: total });
    const notification = new api(title, { body: t("shell.notification.body", { project, reason: t(`shell.notification.reason.${first.reason}`) }), tag: "hello-orca-attention" });
    notification.onclick = () => {
      this.window?.focus();
      notification.close();
    };
    this.shown.push(notification);
  }

  private closeShown(): void {
    for (const notification of this.shown.splice(0)) {
      notification.close();
    }
  }

  private api(): typeof Notification | undefined {
    const view = this.window;
    return view !== null && "Notification" in view ? view.Notification : undefined;
  }
}
