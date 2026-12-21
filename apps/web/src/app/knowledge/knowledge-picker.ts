import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { KnowledgeEntry } from "@orca/protocol";
import { debounceTime, distinctUntilChanged, Subject, switchMap } from "rxjs";
import { t } from "../i18n/i18n";
import { Pill, type PillVariant } from "../ui/pill";
import { type KnowledgeBase, KnowledgeApi } from "./knowledge-api";
import { KIND_VARIANT, kindLabel } from "./knowledge-labels";

const SEARCH_DEBOUNCE_MS = 250;
const PICKER_LIMIT = 8;

/**
 * Search box with a short result list for choosing one entry (relations, merge). Everything the base sees is searched (only proposed and approved entries are offered);
 * `exclude` hides entries (the one being edited). Without a search text the newest entries are shown.
 */
@Component({
  selector: "orca-knowledge-picker",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Pill],
  template: `
    <input
      type="search"
      [attr.aria-label]="label()"
      [attr.placeholder]="label()"
      [value]="text()"
      (input)="typed($event)"
      autocomplete="off"
      data-testid="knowledge-picker-input"
    />
    @if (results(); as list) {
      <ul class="results" role="listbox" [attr.aria-label]="label()" data-testid="knowledge-picker-results">
        @for (entry of list; track entry.id) {
          <li role="option" [attr.aria-selected]="entry.id === selectedId()">
            <button type="button" class="pick" [class.selected]="entry.id === selectedId()" (click)="choose(entry)" data-testid="knowledge-picker-item">
              <orca-pill [variant]="kindVariant(entry)">{{ kindLabel(entry) }}</orca-pill>
              <span class="pick-title">{{ entry.title }}</span>
            </button>
          </li>
        } @empty {
          <li class="hint empty">{{ t("knowledge.picker.noResults") }}</li>
        }
      </ul>
    } @else {
      <p class="hint" role="status">{{ t("knowledge.picker.searching") }}</p>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .results {
      display: grid;
      margin: 0;
      padding: calc(var(--spacing) * 1);
      list-style: none;
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      max-block-size: 14rem;
      overflow-y: auto;
      background: var(--card);
    }
    .pick {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      inline-size: 100%;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2);
      border: 0;
      border-radius: calc(var(--control-radius) * 0.7);
      background: transparent;
      color: var(--foreground);
      text-align: start;
      font: inherit;
      cursor: pointer;
    }
    .pick:hover {
      background: var(--muted);
    }
    .pick.selected {
      background: var(--accent);
      color: var(--accent-foreground);
    }
    .pick-title {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .empty {
      padding: calc(var(--spacing) * 2);
    }
  `,
})
export class KnowledgePicker implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly base = input.required<KnowledgeBase>();
  readonly label = input.required<string>();
  /** Entry IDs that are not offered. */
  readonly exclude = input<readonly string[]>([]);
  /** The entry chosen so far (highlighted). */
  readonly selectedId = input<string | null>(null);
  readonly picked = output<KnowledgeEntry>();

  protected readonly t = t;
  protected readonly text = signal("");
  protected readonly results = signal<readonly KnowledgeEntry[] | undefined>(undefined);
  private readonly queries = new Subject<string>();

  ngOnInit(): void {
    this.queries
      .pipe(
        debounceTime(SEARCH_DEBOUNCE_MS),
        distinctUntilChanged(),
        switchMap((q) => {
          this.results.set(undefined);
          return this.api.list(this.base(), { q, scope: "all", limit: PICKER_LIMIT + this.exclude().length });
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.results.set(response.entries.filter((entry) => !this.exclude().includes(entry.id) && (entry.status === "approved" || entry.status === "proposed")).slice(0, PICKER_LIMIT));
        },
        error: () => {
          this.results.set([]);
        },
      });
    this.queries.next("");
  }

  protected typed(event: Event): void {
    const target = event.target;
    const value = target instanceof HTMLInputElement ? target.value : "";
    this.text.set(value);
    this.queries.next(value);
  }

  protected choose(entry: KnowledgeEntry): void {
    this.picked.emit(entry);
  }

  protected kindLabel(entry: KnowledgeEntry): string {
    return kindLabel(entry.kind);
  }

  protected kindVariant(entry: KnowledgeEntry): PillVariant {
    return KIND_VARIANT[entry.kind];
  }
}
