import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import type { JobRepository } from "@orca/protocol";
import { changeSetEntry } from "./job-labels";

/**
 * Change Set eines Jobs (FR-MERGE-02, FR-CHAT-06 basic): je Repository Branch, Commits, Link zum Pull Request bzw.
 * Vergleich, „keine Änderungen“ oder der Fehler. Freigabe und Merge passieren ausserhalb (FR-MERGE-03).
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
            <code>{{ repository.branch }}</code>
            @if (entry.note !== "") {
              <span class="note">{{ entry.note }}</span>
            }
            @if (entry.link; as link) {
              <a [href]="link.url" target="_blank" rel="noopener noreferrer" data-testid="change-set-link">{{ link.label }}</a>
            }
            @if (entry.error; as message) {
              <span class="field-error" data-testid="change-set-error">Fehler: {{ message }}</span>
            }
          </li>
        }
      </ul>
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
    .empty {
      color: #57606a;
    }
    .empty {
      margin: 0;
    }
  `,
})
export class ChangeSetView {
  readonly repositories = input<readonly JobRepository[]>([]);

  protected entryOf(repository: JobRepository) {
    return changeSetEntry(repository);
  }
}
