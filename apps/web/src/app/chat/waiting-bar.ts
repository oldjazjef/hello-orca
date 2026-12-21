import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import type { Job } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { ChatStore } from "./chat-store";
import { jobTitle } from "./job-labels";

/** Something in the project that waits for the person, offered right above the main chat's composer. */
export interface WaitingItem {
  readonly key: string;
  readonly job: Job;
  readonly text: string;
  readonly tone: "purple" | "warning" | "danger";
  /** Approve and merge right here (the change set waits for approval). */
  readonly approve: boolean;
}

/** At most this many items show; the rest behind "N more". */
const VISIBLE = 3;

/**
 * What waits for the person, from the jobs of the project: change sets to approve, conflicts, questions, sign-ins
 * and plans. Only the newest attempt of each job counts; closed jobs never do. Newest first.
 */
export function waitingItems(jobs: readonly Job[]): WaitingItem[] {
  const newest = new Map<number, Job>();
  for (const job of jobs) {
    const known = newest.get(job.number);
    if (known === undefined || job.attempt > known.attempt) {
      newest.set(job.number, job);
    }
  }
  const items: WaitingItem[] = [];
  for (const job of [...newest.values()].sort((a, b) => b.number - a.number)) {
    if (job.closedAt !== null) {
      continue;
    }
    const label = `#${String(job.number)} ${jobTitle(job)}`;
    if (job.pendingDecision === "approval") {
      items.push({ key: `approval-${job.id}`, job, text: t("chat.waiting.approval", { job: label }), tone: "purple", approve: true });
    } else if (job.pendingDecision === "conflict") {
      items.push({ key: `conflict-${job.id}`, job, text: t("chat.waiting.conflict", { job: label }), tone: "danger", approve: false });
    } else if (job.waitingForLogin !== null) {
      items.push({ key: `login-${job.id}`, job, text: t("chat.waiting.login", { job: label }), tone: "warning", approve: false });
    } else if (job.status === "waiting_for_input") {
      items.push({ key: `question-${job.id}`, job, text: t("chat.waiting.question", { job: label }), tone: "warning", approve: false });
    } else if (job.plan?.status === "proposed") {
      items.push({ key: `plan-${job.id}`, job, text: t("chat.waiting.plan", { job: label }), tone: "purple", approve: false });
    }
  }
  return items;
}

/**
 * "Waiting on you" above the main chat's composer: tasks that need the person can be approved or opened from here,
 * without scrolling through the chat history to find their card.
 */
@Component({
  selector: "orca-waiting-bar",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (items().length > 0) {
      <section class="waiting" [attr.aria-label]="t('chat.waiting.heading')" data-testid="waiting-bar">
        <ul>
          @for (item of shown(); track item.key) {
            <li [class]="'item item--' + item.tone" data-testid="waiting-item">
              <span class="text">{{ item.text }}</span>
              <span class="buttons">
                @if (item.approve) {
                  <button
                    type="button"
                    class="btn btn-primary btn-sm"
                    [disabled]="store.changeSetBusy()"
                    (click)="store.approveChangeSet(item.job)"
                    data-testid="waiting-approve"
                  >
                    {{ t("chat.work.approve") }}
                  </button>
                }
                <button type="button" class="btn btn-sm" (click)="store.openThread(item.job.threadRootMessageId)" data-testid="waiting-open">
                  {{ t("chat.message.open") }}
                </button>
              </span>
            </li>
          }
        </ul>
        @if (items().length > visible) {
          <button type="button" class="more" (click)="expanded.set(!expanded())" [attr.aria-expanded]="expanded()" data-testid="waiting-more">
            {{ expanded() ? t("chat.waiting.less") : t("chat.waiting.more", { count: items().length - visible }) }}
          </button>
        }
      </section>
    }
  `,
  styles: `
    :host {
      display: block;
      min-inline-size: 0;
    }
    .waiting {
      display: grid;
      gap: calc(var(--spacing) * 1);
      margin-block-end: calc(var(--spacing) * 2);
    }
    ul {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      margin: 0;
      padding: 0;
      list-style: none;
      max-block-size: 40vh;
      overflow-y: auto;
    }
    .item {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
      font-size: var(--text-sm);
    }
    .item--purple {
      background: var(--purple-bg);
      color: var(--purple-fg);
    }
    .item--warning {
      background: var(--warning-bg);
      color: var(--warning-fg);
    }
    .item--danger {
      background: var(--danger-bg);
      color: var(--danger-fg);
    }
    .text {
      flex: 1 1 14rem;
      min-inline-size: 0;
      font-weight: 600;
      overflow: hidden;
      display: -webkit-box;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
      overflow-wrap: anywhere;
    }
    .buttons {
      display: flex;
      gap: calc(var(--spacing) * 2);
    }
    .more {
      justify-self: start;
      border: 0;
      padding: 0;
      background: none;
      color: var(--primary);
      font-size: var(--text-sm);
      cursor: pointer;
    }
  `,
})
export class WaitingBar {
  protected readonly store = inject(ChatStore);
  protected readonly t = t;
  protected readonly visible = VISIBLE;
  protected readonly expanded = signal(false);

  protected readonly items = computed(() => waitingItems(this.store.jobs()));
  protected readonly shown = computed(() => (this.expanded() ? this.items() : this.items().slice(0, VISIBLE)));
}
