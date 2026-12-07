import { ChangeDetectionStrategy, Component, input, output } from "@angular/core";
import type { ChangeSet, ChangeSetStatus, JobRepository, PullRequestState } from "@orca/protocol";
import { changeSetEntry } from "./job-labels";

/** Deutsche Namen der Zustände eines Change Sets (FR-MERGE-03/04). */
export const CHANGE_SET_STATUS_LABELS: Readonly<Record<ChangeSetStatus, string>> = {
  open: "offen",
  approved: "freigegeben",
  merging: "wird gemergt",
  merged: "gemergt",
  partially_merged: "teilweise gemergt",
  conflict: "Konflikt",
  failed: "fehlgeschlagen",
  closed: "geschlossen",
};

/** Deutsche Namen der PR-Zustände (FR-CHAT-06). */
export const PR_STATE_LABELS: Readonly<Record<PullRequestState, string>> = {
  open: "offen",
  merged: "gemergt",
  closed: "geschlossen",
  conflict: "Konflikt",
  unknown: "unbekannt",
};

/** Ob die Aktion „Freigeben und mergen“ angezeigt wird: der Benutzer darf es, das Change Set ist offen und mergebar. */
export function showApprove(changeSet: ChangeSet): boolean {
  return changeSet.canApprove && changeSet.status === "open" && changeSet.mergeableByOrca;
}

/** Ob „Status aktualisieren“ angezeigt wird: nicht während ein Merge vorbereitet oder ausgeführt wird. */
export function showRefresh(changeSet: ChangeSet): boolean {
  return changeSet.status !== "approved" && changeSet.status !== "merging";
}

/** Ob „Konflikt von Agent lösen lassen“ angezeigt wird: nur bei einem Konflikt und für Berechtigte. */
export function showResolveConflicts(changeSet: ChangeSet): boolean {
  return changeSet.canResolveConflicts && changeSet.status === "conflict";
}

/**
 * Change Set eines Jobs (FR-MERGE-02..05, FR-CHAT-06): je Repository Branch, Merge-Reihenfolge, PR-Zustand, Link zum
 * Pull Request bzw. Vergleich, „manuell mergen“ ohne PR, der Fehler. Darunter Status, Merge-Methode und die Aktionen.
 * Der Server prüft jede Aktion; die Schaltflächen zeigen nur, was der Benutzer dürfen kann.
 */
@Component({
  selector: "orca-change-set",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="change-set" aria-labelledby="change-set-heading" data-testid="change-set">
      <h4 id="change-set-heading">Change Set</h4>
      @if (repositories().length === 0) {
        <p class="empty" data-testid="change-set-empty">Noch keine Ergebnisse.</p>
      }
      <ul>
        @for (repository of repositories(); track repository.alias) {
          @let entry = entryOf(repository);
          <li data-testid="change-set-item">
            <strong>{{ repository.alias }}</strong>
            @if (repository.mergeOrder !== null) {
              <span class="order" data-testid="merge-order">Reihenfolge {{ repository.mergeOrder + 1 }}</span>
            }
            <code>{{ repository.branch }}</code>
            @if (repository.prState !== null) {
              <span class="badge" [attr.data-state]="repository.prState" data-testid="pr-state">{{ prStateLabel(repository.prState) }}</span>
            }
            @if (entry.note !== "") {
              <span class="note">{{ entry.note }}</span>
            }
            @if (entry.link; as link) {
              <a [href]="link.url" target="_blank" rel="noopener noreferrer" data-testid="change-set-link">{{ link.label }}</a>
            }
            @if (repository.pushed && repository.prNumber === null) {
              <span class="note" data-testid="manual-merge">manuell mergen</span>
            }
            @if (entry.error; as message) {
              <span class="field-error" data-testid="change-set-error">Fehler: {{ message }}</span>
            }
            @if (repository.mergeError; as message) {
              <span class="field-error" data-testid="merge-error">Merge: {{ message }}</span>
            }
          </li>
        }
      </ul>

      @if (changeSet(); as current) {
        <dl class="facts">
          <dt>Status</dt>
          <dd data-testid="change-set-status">{{ statusLabel(current.status) }}</dd>
          <dt>Merge-Methode</dt>
          <dd>{{ current.mergeMethod }}</dd>
          @if (current.approvedByName !== null) {
            <dt>Freigegeben von</dt>
            <dd data-testid="change-set-approver">{{ current.approvedByName }}</dd>
          }
        </dl>
        @if (!current.mergeableByOrca) {
          <p class="hint" data-testid="change-set-manual">Orca kann dieses Change Set nicht mergen: Mindestens ein Repository hat keinen Pull Request. Bitte manuell mergen.</p>
        }
        @if (current.error; as message) {
          <p class="field-error" role="status" data-testid="change-set-final">{{ message }}</p>
        }
        <div class="actions">
          @if (showApprove(current)) {
            <button type="button" (click)="approve.emit()" [disabled]="busy()" data-testid="approve-merge">Freigeben und mergen</button>
          }
          @if (showRefresh(current)) {
            <button type="button" (click)="refresh.emit()" [disabled]="busy()" data-testid="refresh-change-set">Status aktualisieren</button>
          }
          @if (showResolveConflicts(current)) {
            <button type="button" (click)="resolveConflicts.emit()" [disabled]="busy()" data-testid="resolve-conflicts">Konflikt von Agent lösen lassen</button>
          }
        </div>
      }
    </section>
  `,
  styles: `
    h4 {
      margin: 0 0 0.25rem;
    }
    ul {
      list-style: none;
      padding: 0;
      margin: 0;
      display: grid;
      gap: 0.375rem;
    }
    li {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      align-items: baseline;
    }
    .note,
    .empty,
    .order {
      color: var(--muted-foreground);
    }
    .empty {
      margin: 0;
    }
    .badge {
      border: 1px solid var(--border);
      border-radius: 999px;
      padding: 0 0.5rem;
      font-size: 0.875rem;
    }
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 0.25rem 0.75rem;
      margin: 0.5rem 0 0;
    }
    .facts dd {
      margin: 0;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    .hint {
      color: var(--muted-foreground);
      margin: 0.25rem 0 0;
    }
  `,
})
export class ChangeSetView {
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
