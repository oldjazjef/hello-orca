import { computed, effect, inject, Injectable, signal } from "@angular/core";
import { Title } from "@angular/platform-browser";
import { type RouterStateSnapshot, TitleStrategy } from "@angular/router";
import { ChatActivityStore } from "../chat/chat-activity";
import { AttentionSettings } from "./attention-settings";

/** The tab title with the number of chats waiting on you in front: «(2) Project». */
export function countedTitle(base: string, count: number): string {
  return count > 0 ? `(${String(count)}) ${base}` : base;
}

/** The title without a number added by `countedTitle`. */
export function uncountedTitle(title: string): string {
  return title.replace(/^\(\d+\) /, "");
}

/**
 * Route titles as usual, plus the number of chats waiting on you (setting «Number in the browser tab»), so that a tab in
 * the background still shows that something needs you.
 */
@Injectable({ providedIn: "root" })
export class AttentionTitleStrategy extends TitleStrategy {
  private readonly title = inject(Title);
  private readonly settings = inject(AttentionSettings);
  private readonly activity = inject(ChatActivityStore);
  private readonly base = signal<string | undefined>(undefined);
  private readonly count = computed(() => (this.settings.value().tabCount ? this.activity.attention().length : 0));

  constructor() {
    super();
    effect(() => {
      const base = this.base();
      if (base !== undefined) {
        this.title.setTitle(countedTitle(base, this.count()));
      }
    });
  }

  override updateTitle(snapshot: RouterStateSnapshot): void {
    // Routes without a title keep the current one (without an earlier number).
    this.base.set(this.buildTitle(snapshot) ?? uncountedTitle(this.title.getTitle()));
  }
}
