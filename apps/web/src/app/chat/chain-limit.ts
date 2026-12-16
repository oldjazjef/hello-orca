import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { ChainDecisionRequest, Job } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { ChatStore } from "./chat-store";

/**
 * The limit named in the queue reason of a held job ("Loop protection: … (25 jobs)"), translated; the server text if it
 * does not fit the pattern.
 */
export function chainLimitText(queueReason: string | null): string {
  const inner = /\(([^()]+)\)\s*$/.exec(queueReason ?? "")?.[1] ?? "";
  const match = /^(.+) (jobs|run time|costs|tokens)$/.exec(inner);
  if (match === null) {
    return inner === "" ? (queueReason ?? "") : inner;
  }
  const value = match[1] ?? "";
  switch (match[2]) {
    case "jobs":
      return t("chat.chainLimit.limits.jobs", { value });
    case "run time":
      return t("chat.chainLimit.limits.runtime", { value });
    case "costs":
      return t("chat.chainLimit.limits.cost", { value });
    default:
      return t("chat.chainLimit.limits.tokens", { value });
  }
}

/**
 * Loop protection: notice on a job whose automatic chain has reached a limit, with the decision. "Continue" gives the chain
 * its limits once more, "Stop" cancels the chain's waiting jobs. The server checks permissions.
 */
@Component({
  selector: "orca-chain-limit",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (job().chainHeld) {
      <span class="chain-limit" role="status" data-testid="chain-limit">
        <span>{{ t("chat.chainLimit.message", { limit: limit() }) }}</span>
        <span class="actions">
          <button type="button" class="btn btn-sm btn-primary" [disabled]="busy()" (click)="$event.stopPropagation(); decide('continue')" data-testid="chain-continue">
            {{ t("chat.chainLimit.continue") }}
          </button>
          <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="$event.stopPropagation(); decide('stop')" data-testid="chain-stop">{{ t("chat.chainLimit.stop") }}</button>
        </span>
        @if (error(); as message) {
          <span class="field-error" role="alert">{{ message }}</span>
        }
      </span>
    }
  `,
  styles: `
    .chain-limit {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--radius, 0.5rem);
      background: var(--warning-bg);
      color: var(--warning-fg);
      font-size: var(--text-sm);
    }
    .actions {
      display: inline-flex;
      gap: calc(var(--spacing) * 2);
    }
  `,
})
export class ChainLimit {
  protected readonly t = t;
  readonly job = input.required<Pick<Job, "id" | "chainHeld" | "queueReason">>();
  private readonly store = inject(ChatStore);
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly limit = computed(() => chainLimitText(this.job().queueReason));

  protected decide(action: ChainDecisionRequest["action"]): void {
    const { workspaceId, projectId } = this.store.projectScope;
    this.busy.set(true);
    this.error.set(null);
    this.api
      .decideChain(workspaceId, projectId, this.job().id, action)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("chat.chainLimit.failed")));
        },
      });
  }
}
