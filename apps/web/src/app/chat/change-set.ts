import { ChangeDetectionStrategy, Component, input, output } from "@angular/core";
import type { ChangeSet, ChangeSetStatus, JobRepository, PullRequestState } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { Pill, type PillVariant } from "../ui/pill";
import { changeSetEntry } from "./job-labels";

/** Names of the change set states in the active language (FR-MERGE-03/04); getters, so reads follow language changes. */
export const CHANGE_SET_STATUS_LABELS: Readonly<Record<ChangeSetStatus, string>> = {
  get open() {
    return t("chat.changeSet.status.open");
  },
  get approved() {
    return t("chat.changeSet.status.approved");
  },
  get merging() {
    return t("chat.changeSet.status.merging");
  },
  get merged() {
    return t("chat.changeSet.status.merged");
  },
  get partially_merged() {
    return t("chat.changeSet.status.partiallyMerged");
  },
  get conflict() {
    return t("chat.changeSet.status.conflict");
  },
  get failed() {
    return t("chat.changeSet.status.failed");
  },
  get closed() {
    return t("chat.changeSet.status.closed");
  },
};

/** Names of the PR states in the active language (FR-CHAT-06). */
export const PR_STATE_LABELS: Readonly<Record<PullRequestState, string>> = {
  get open() {
    return t("chat.changeSet.prState.open");
  },
  get merged() {
    return t("chat.changeSet.prState.merged");
  },
  get closed() {
    return t("chat.changeSet.prState.closed");
  },
  get conflict() {
    return t("chat.changeSet.prState.conflict");
  },
  get unknown() {
    return t("chat.changeSet.prState.unknown");
  },
};

/** Whether the "Approve and merge" action is shown: the user may, and the change set is open and mergeable. */
export function showApprove(changeSet: ChangeSet): boolean {
  return changeSet.canApprove && changeSet.status === "open" && changeSet.mergeableByOrca;
}

/** Whether "Refresh status" is shown: not while a merge is being prepared or run. */
export function showRefresh(changeSet: ChangeSet): boolean {
  return changeSet.status !== "approved" && changeSet.status !== "merging";
}

/** Whether "Have an agent resolve the conflict" is shown: only for a conflict and for authorised users. */
export function showResolveConflicts(changeSet: ChangeSet): boolean {
  return changeSet.canResolveConflicts && changeSet.status === "conflict";
}

/**
 * Change set of a job (FR-MERGE-02..05, FR-CHAT-06): per repository the branch, merge order, PR state, link to the
 * pull request or comparison, "merge manually" without a PR, and the error. Below that the status, merge method and
 * the actions. The server checks every action; the buttons only show what the user may be able to do.
 */
@Component({
  selector: "orca-change-set",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Pill],
  template: `
    <section class="change-set" aria-labelledby="change-set-heading" data-testid="change-set">
      <header class="head">
        <h4 id="change-set-heading">{{ t("chat.changeSet.heading") }}</h4>
        @if (changeSet(); as current) {
          <orca-pill [variant]="statusVariant(current.status)" data-testid="change-set-status">{{ statusLabel(current.status) }}</orca-pill>
        }
      </header>
      @if (repositories().length === 0) {
        <p class="empty" data-testid="change-set-empty">{{ t("chat.changeSet.empty") }}</p>
      }
      <ul>
        @for (repository of repositories(); track repository.alias) {
          @let entry = entryOf(repository);
          <li data-testid="change-set-item">
            <strong>{{ repository.alias }}</strong>
            @if (repository.mergeOrder !== null) {
              <span class="note" data-testid="merge-order">{{ t("chat.changeSet.order", { order: repository.mergeOrder + 1 }) }}</span>
            }
            <code>{{ repository.branch }}</code>
            @if (repository.prState !== null) {
              <orca-pill [variant]="prVariant(repository.prState)" [attr.data-state]="repository.prState" data-testid="pr-state">{{ prStateLabel(repository.prState) }}</orca-pill>
            }
            @if (entry.note !== "") {
              <span class="note">{{ entry.note }}</span>
            }
            @if (entry.link; as link) {
              <a [href]="link.url" target="_blank" rel="noopener noreferrer" data-testid="change-set-link">{{ t("chat.changeSet.linkWithArrow", { label: link.label }) }}</a>
            }
            @if (repository.pushed && repository.prNumber === null) {
              <span class="note" data-testid="manual-merge">{{ t("chat.changeSet.mergeManually") }}</span>
            }
            @if (entry.error; as message) {
              <span class="field-error" data-testid="change-set-error">{{ t("chat.changeSet.error", { message }) }}</span>
            }
            @if (repository.mergeError; as message) {
              <span class="field-error" data-testid="merge-error">{{ t("chat.changeSet.mergeError", { message }) }}</span>
            }
          </li>
        }
      </ul>

      @if (changeSet(); as current) {
        <dl class="facts">
          <dt>{{ t("chat.changeSet.mergeMethod") }}</dt>
          <dd>{{ current.mergeMethod }}</dd>
          @if (current.approvedByName !== null) {
            <dt>{{ t("chat.changeSet.approvedBy") }}</dt>
            <dd data-testid="change-set-approver">{{ current.approvedByName }}</dd>
          }
        </dl>
        @if (current.autoMergeNote; as note) {
          <p class="auto-merge-note" role="status" data-testid="auto-merge-note">{{ note }}</p>
        }
        @if (!current.mergeableByOrca) {
          <p class="hint" data-testid="change-set-manual">{{ t("chat.changeSet.notMergeable") }}</p>
        }
        @if (current.error; as message) {
          <p class="field-error" role="status" data-testid="change-set-final">{{ message }}</p>
        }
        <div class="actions">
          @if (showRefresh(current)) {
            <button type="button" (click)="refresh.emit()" [disabled]="busy()" data-testid="refresh-change-set">{{ t("chat.changeSet.refresh") }}</button>
          }
          @if (showResolveConflicts(current)) {
            <button type="button" (click)="resolveConflicts.emit()" [disabled]="busy()" data-testid="resolve-conflicts">{{ t("chat.changeSet.resolveConflicts") }}</button>
          }
          @if (showApprove(current)) {
            <button type="button" class="btn btn-primary" (click)="approve.emit()" [disabled]="busy()" data-testid="approve-merge">{{ t("chat.changeSet.approveAndMerge") }}</button>
          }
        </div>
      }
    </section>
  `,
  styles: `
    .change-set {
      display: grid;
      gap: calc(var(--spacing) * 3);
      padding: var(--card-padding);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-xs);
    }
    .head {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    ul {
      list-style: none;
      padding: 0;
      margin: 0;
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    li {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
      align-items: center;
      font-size: var(--text-sm);
    }
    .note,
    .empty {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: calc(var(--spacing) * 1) calc(var(--spacing) * 3);
      margin: 0;
      font-size: var(--text-sm);
    }
    .facts dt {
      color: var(--muted-foreground);
    }
    .facts dd {
      margin: 0;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: calc(var(--spacing) * 2);
    }
    .actions:empty {
      display: none;
    }
    .auto-merge-note {
      margin: 0;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
      background: var(--muted);
      color: var(--foreground);
      font-size: var(--text-sm);
    }
  `,
})
export class ChangeSetView {
  protected readonly t = t;
  readonly repositories = input<readonly JobRepository[]>([]);
  readonly changeSet = input<ChangeSet | null>(null);
  readonly busy = input(false);

  readonly approve = output();
  readonly refresh = output();
  readonly resolveConflicts = output();

  protected entryOf(repository: JobRepository) {
    return changeSetEntry(repository);
  }

  protected statusLabel(status: ChangeSetStatus): string {
    return CHANGE_SET_STATUS_LABELS[status];
  }

  protected statusVariant(status: ChangeSetStatus): PillVariant {
    switch (status) {
      case "open":
        return "info";
      case "approved":
      case "merging":
        return "warning";
      case "merged":
        return "success";
      case "partially_merged":
        return "warning";
      case "conflict":
      case "failed":
        return "danger";
      case "closed":
        return "neutral";
    }
  }

  protected prVariant(state: PullRequestState): PillVariant {
    switch (state) {
      case "open":
        return "info";
      case "merged":
        return "success";
      case "conflict":
        return "danger";
      case "closed":
      case "unknown":
        return "neutral";
    }
  }

  protected prStateLabel(state: PullRequestState): string {
    return PR_STATE_LABELS[state];
  }

  protected showApprove(changeSet: ChangeSet): boolean {
    return showApprove(changeSet);
  }

  protected showRefresh(changeSet: ChangeSet): boolean {
    return showRefresh(changeSet);
  }

  protected showResolveConflicts(changeSet: ChangeSet): boolean {
    return showResolveConflicts(changeSet);
  }
}
