import { DOCUMENT } from "@angular/common";
import { computed, inject, Injectable, signal } from "@angular/core";
import { type AttentionReason, BLOCKING_ATTENTION_REASONS, type ChatActivity, type ChatActivityState, type PendingDecision } from "@orca/protocol";
import { z } from "zod";

export const ATTENTION_SETTINGS_KEY = "hello-orca.attention";

/** Reasons a person can switch off; questions and sign-ins always count because an agent is blocked until then. */
export const OPTIONAL_ATTENTION_REASONS = ["plan", "approval", "conflict"] as const satisfies readonly AttentionReason[];
export type OptionalAttentionReason = (typeof OPTIONAL_ATTENTION_REASONS)[number];

/** What counts as "waiting on you" and how hello-orca points it out. Stored per browser. */
export const AttentionSettingsValue = z.object({
  /** Optional reasons that count as "waiting on you" (yellow dot, «Active» in the runs). */
  reasons: z.object({ plan: z.boolean(), approval: z.boolean(), conflict: z.boolean() }),
  /** Number of chats waiting on you in front of the browser tab title: «(2) hello-orca». */
  tabCount: z.boolean(),
  /** System notification when something new waits on you while the tab is in the background. */
  notify: z.boolean(),
});
export type AttentionSettingsValue = z.infer<typeof AttentionSettingsValue>;

/** Best practice: everything a human has to decide counts, the tab shows the number, notifications only on request. */
export const DEFAULT_ATTENTION_SETTINGS: AttentionSettingsValue = {
  reasons: { plan: true, approval: true, conflict: true },
  tabCount: true,
  notify: false,
};

/** Whether the reason counts as "waiting on you" under the settings. */
export function countsAsAttention(reason: AttentionReason, settings: AttentionSettingsValue): boolean {
  return isOptionalReason(reason) ? settings.reasons[reason] : BLOCKING_ATTENTION_REASONS.includes(reason);
}

function isOptionalReason(reason: AttentionReason): reason is OptionalAttentionReason {
  return OPTIONAL_ATTENTION_REASONS.some((optional) => optional === reason);
}

/** The reasons of a chat that count under the settings. */
export function countedReasons(reasons: readonly AttentionReason[], settings: AttentionSettingsValue): readonly AttentionReason[] {
  return reasons.filter((reason) => countsAsAttention(reason, settings));
}

/** State of a chat under the settings: `attention` if a counted reason remains, else `working` while a job is open. */
export function effectiveState(entry: ChatActivity, settings: AttentionSettingsValue): ChatActivityState | undefined {
  if (countedReasons(entry.reasons, settings).length > 0) {
    return "attention";
  }
  return entry.working ? "working" : undefined;
}

/** Whether a job's pending decision about its change set counts as "waiting on you". */
export function decisionCounts(decision: PendingDecision | null | undefined, settings: AttentionSettingsValue): decision is PendingDecision {
  return decision !== null && decision !== undefined && settings.reasons[decision];
}

/** The person's choices for "waiting on you", kept in localStorage. */
@Injectable({ providedIn: "root" })
export class AttentionSettings {
  private readonly storage = inject(DOCUMENT).defaultView?.localStorage;
  private readonly valueSignal = signal<AttentionSettingsValue>(this.stored());

  readonly value = this.valueSignal.asReadonly();
  readonly reasons = computed(() => this.valueSignal().reasons);

  setReason(reason: OptionalAttentionReason, enabled: boolean): void {
    this.update({ ...this.valueSignal(), reasons: { ...this.valueSignal().reasons, [reason]: enabled } });
  }

  setTabCount(enabled: boolean): void {
    this.update({ ...this.valueSignal(), tabCount: enabled });
  }

  setNotify(enabled: boolean): void {
    this.update({ ...this.valueSignal(), notify: enabled });
  }

  reset(): void {
    this.update(DEFAULT_ATTENTION_SETTINGS);
  }

  private update(value: AttentionSettingsValue): void {
    this.valueSignal.set(value);
    try {
      this.storage?.setItem(ATTENTION_SETTINGS_KEY, JSON.stringify(value));
    } catch {
      // Without storage (private mode) the choice only lasts until the next reload.
    }
  }

  private stored(): AttentionSettingsValue {
    try {
      const raw = this.storage?.getItem(ATTENTION_SETTINGS_KEY) ?? null;
      if (raw === null) {
        return DEFAULT_ATTENTION_SETTINGS;
      }
      const parsed = AttentionSettingsValue.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : DEFAULT_ATTENTION_SETTINGS;
    } catch {
      return DEFAULT_ATTENTION_SETTINGS;
    }
  }
}
