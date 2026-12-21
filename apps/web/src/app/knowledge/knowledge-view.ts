import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, output, signal, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { KnowledgeKind, type KnowledgeEntry, type KnowledgeEntryDetail, type KnowledgeScopeFilter, KnowledgeStatus } from "@orca/protocol";
import { debounceTime, distinctUntilChanged, expand, filter, last, map, type Observable, of, Subject } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { formatDate, t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";
import { Pill, type PillVariant } from "../ui/pill";
import { type KnowledgeBase, KnowledgeApi, type KnowledgeQuery } from "./knowledge-api";
import { KnowledgeDetail } from "./knowledge-detail";
import { KnowledgeEntryDialog } from "./knowledge-entry-dialog";
import { actorName, KIND_VARIANT, kindLabel, type KnowledgeRights, scopeFilterLabel, scopeLabel, STATUS_VARIANT, statusLabel } from "./knowledge-labels";

const SEARCH_DEBOUNCE_MS = 300;
const RELOAD_DEBOUNCE_MS = 400;
const PAGE_SIZE = 30;
const MAX_PAGE = 100;
/** How many entries the "probably outdated" filter reads at most. */
const FLAG_SCAN_MAX = 1000;

/** State of the page-by-page read for the "probably outdated" filter: the flagged entries so far and the next offset (`null` at the end). */
interface FlagScan {
  readonly flagged: readonly KnowledgeEntry[];
  readonly next: number | null;
}

/** Scope choices of the filter, in the order shown. */
const SCOPE_FILTERS: readonly KnowledgeScopeFilter[] = ["all", "own", "shared", "workspace", "instance"];

/**
 * List of a knowledge base with search, filters and "load more", and the open entry as a panel next to it. Used by the
 * project tab and by the workspace/instance page. The open entry is passed in and reported back (so it can live in the URL).
 */
@Component({
  selector: "orca-knowledge-view",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Pill, KnowledgeDetail, KnowledgeEntryDialog],
  template: `
    <div class="list-col">
      <div class="section-head">
        <div>
          <h2 id="knowledge-list-heading">{{ heading() ?? t("knowledge.list.heading") }}</h2>
          <p class="hint">{{ description() ?? t("knowledge.list.description") }}</p>
        </div>
        @if (rights().canCreate) {
          <button type="button" class="btn btn-primary" (click)="creating.set(true)" data-testid="knowledge-new">{{ t("knowledge.list.newEntry") }}</button>
        }
      </div>
      @if (note(); as text) {
        <p class="hint card card--dashed" data-testid="knowledge-note">{{ text }}</p>
      }

      <div class="filters" role="search">
        <input
          type="search"
          class="search"
          [attr.aria-label]="t('knowledge.list.searchLabel')"
          [attr.placeholder]="t('knowledge.list.searchPlaceholder')"
          [value]="search()"
          (input)="onSearch($event)"
          autocomplete="off"
          data-testid="knowledge-search"
        />
        <select [attr.aria-label]="t('knowledge.list.kindLabel')" (change)="onKind($event)" data-testid="knowledge-filter-kind">
          <option value="" [selected]="kind() === ''">{{ t("knowledge.list.allKinds") }}</option>
          @for (option of kinds; track option) {
            <option [value]="option" [selected]="kind() === option">{{ kindLabel(option) }}</option>
          }
        </select>
        <select [attr.aria-label]="t('knowledge.list.statusLabel')" (change)="onStatus($event)" data-testid="knowledge-filter-status">
          <option value="" [selected]="status() === ''">{{ t("knowledge.list.allStatuses") }}</option>
          @for (option of statuses; track option) {
            <option [value]="option" [selected]="status() === option">{{ statusLabel(option) }}</option>
          }
        </select>
        @if (base().kind === "project") {
          <select [attr.aria-label]="t('knowledge.list.scopeLabel')" (change)="onScope($event)" data-testid="knowledge-filter-scope">
            @for (option of scopes; track option) {
              <option [value]="option" [selected]="scope() === option">{{ scopeFilterLabel(option) }}</option>
            }
          </select>
        }
        <label class="flag-filter" [class.on]="flaggedOnly()">
          <input type="checkbox" [checked]="flaggedOnly()" (change)="onFlagged($event)" data-testid="knowledge-filter-flagged" />
          {{ t("knowledge.flag.filter") }}
        </label>
      </div>

      @if (loadError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
      @if (entries(); as list) {
        @if (list.length === 0) {
          <p class="hint card card--dashed" data-testid="knowledge-empty">{{ filtered() ? t("knowledge.list.emptyFiltered") : emptyText() }}</p>
        } @else {
          <ul class="rows" [attr.aria-labelledby]="'knowledge-list-heading'" data-testid="knowledge-list">
            @for (entry of list; track entry.id) {
              <li>
                <button
                  type="button"
                  class="row"
                  [class.row--proposed]="entry.status === 'proposed'"
                  [class.row--faded]="entry.status === 'outdated' || entry.status === 'rejected' || entry.status === 'superseded'"
                  [class.selected]="entry.id === selectedId()"
                  [attr.aria-current]="entry.id === selectedId() ? 'true' : null"
                  (click)="entrySelect.emit(entry.id)"
                  data-testid="knowledge-row"
                >
                  <span class="row-badges">
                    <orca-pill [variant]="kindVariant(entry)">{{ kindLabel(entry.kind) }}</orca-pill>
                    <orca-pill [variant]="statusVariant(entry)">{{ statusLabel(entry.status) }}</orca-pill>
                    @if (entry.flaggedAt !== null) {
                      <orca-pill variant="warning" data-testid="knowledge-row-flag-pill">{{ t("knowledge.flag.badge") }}</orca-pill>
                    }
                    @if (scopeOf(entry); as label) {
                      <orca-pill>{{ label }}</orca-pill>
                    }
                  </span>
                  <span class="row-title">{{ entry.title }}</span>
                  @if (excerpt(entry); as text) {
                    <span class="row-body">{{ text }}</span>
                  }
                  @if (entry.flaggedAt !== null) {
                    <span class="row-flag" data-testid="knowledge-row-flag">
                      <strong>{{ t("knowledge.flag.since", { date: dateOf(entry.flaggedAt) }) }}</strong>
                      @if (entry.flaggedReason; as reason) {
                        {{ reason }}
                      }
                    </span>
                  }
                  <span class="row-meta hint">
                    {{ t("knowledge.list.by", { name: actorName(entry) }) }} · {{ t("knowledge.list.updated", { date: dateOf(entry) }) }}
                    @if (entry.sourceCount > 0) {
                      · {{ entry.sourceCount === 1 ? t("knowledge.list.sourceCountOne") : t("knowledge.list.sourceCount", { count: entry.sourceCount }) }}
                    }
                  </span>
                </button>
              </li>
            }
          </ul>
          <div class="more">
            <span class="hint" data-testid="knowledge-total">{{ t("knowledge.list.total", { shown: list.length, total: total() }) }}</span>
            @if (list.length < total()) {
              <button type="button" class="btn btn-sm" [disabled]="loadingMore()" (click)="loadMore()" data-testid="knowledge-load-more">
                {{ loadingMore() ? t("knowledge.list.loadingMore") : t("knowledge.list.loadMore") }}
              </button>
            }
          </div>
        }
      } @else if (loadError() === null) {
        <p class="hint" role="status">{{ t("knowledge.list.loading") }}</p>
      }
    </div>

    @if (selectedId(); as id) {
      <aside class="detail-col" [attr.aria-label]="t('knowledge.detail.sources')" data-testid="knowledge-detail-panel">
        <orca-knowledge-detail
          [base]="base()"
          [rights]="rights()"
          [entryId]="id"
          (changed)="onDetailChanged($event)"
          (closed)="entrySelect.emit(null)"
          (openEntry)="entrySelect.emit($event)"
        />
      </aside>
    }

    @if (creating()) {
      <orca-knowledge-entry-dialog [base]="base()" mode="create" [proposeNote]="!rights().canReview && base().kind === 'project'" (saved)="onCreated($event)" (closed)="creating.set(false)" />
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: calc(var(--spacing) * 6);
      align-items: start;
      min-block-size: 0;
    }
    :host(.has-detail) {
      grid-template-columns: minmax(0, 1fr) minmax(0, 30rem);
    }
    .list-col {
      display: grid;
      gap: calc(var(--spacing) * 4);
      min-inline-size: 0;
    }
    .detail-col {
      position: sticky;
      inset-block-start: 0;
      max-block-size: calc(100dvh - var(--header-height) - 8rem);
      overflow-y: auto;
      padding: calc(var(--spacing) * 4) calc(var(--spacing) * 5);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-xs);
    }
    .filters {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
    .search {
      flex: 1 1 14rem;
      min-inline-size: 0;
    }
    .filters select {
      inline-size: auto;
    }
    .rows {
      display: grid;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .row {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      inline-size: 100%;
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      color: var(--card-foreground);
      text-align: start;
      font: inherit;
      cursor: pointer;
      box-shadow: var(--shadow-xs);
    }
    .row:hover {
      border-color: var(--input);
    }
    .row.selected {
      border-color: var(--primary);
      box-shadow: 0 0 0 var(--border-width) var(--primary);
    }
    .row--proposed {
      border-style: dashed;
      border-color: var(--input);
      background: color-mix(in oklch, var(--muted) 70%, var(--card));
    }
    .row-flag {
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
      background: var(--warning-bg);
      color: var(--warning-fg);
      font-size: var(--text-sm);
      overflow-wrap: anywhere;
    }
    .flag-filter {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      padding: 0 calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--input);
      border-radius: var(--control-radius);
      font-size: var(--text-sm);
      white-space: nowrap;
      cursor: pointer;
    }
    .flag-filter.on {
      border-color: var(--warning-fg);
      background: var(--warning-bg);
      color: var(--warning-fg);
      font-weight: 600;
    }
    .row--faded .row-title,
    .row--faded .row-body {
      color: var(--muted-foreground);
    }
    .row-badges {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 1.5);
    }
    .row-title {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .row-body {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .more {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: calc(var(--spacing) * 3);
    }
    @media (max-width: 64rem) {
      :host(.has-detail) {
        grid-template-columns: minmax(0, 1fr);
      }
      .detail-col {
        position: fixed;
        inset: 0;
        z-index: 40;
        max-block-size: none;
        border-radius: 0;
      }
    }
  `,
  host: { "[class.has-detail]": "selectedId() !== null" },
})
export class KnowledgeView implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);

  readonly base = input.required<KnowledgeBase>();
  readonly rights = input.required<KnowledgeRights>();
  readonly heading = input<string | null>(null);
  readonly description = input<string | null>(null);
  /** A hint above the list, e.g. that the base is read-only for this person. */
  readonly note = input<string | null>(null);
  /** The text of the empty state without filters. */
  readonly emptyMessage = input<string | null>(null);
  readonly selectedId = input<string | null>(null);
  /** Opens with the filter "probably outdated" on (link from the maintenance card). */
  readonly startFlagged = input(false);
  readonly entrySelect = output<string | null>();
  /** An entry was created, edited or reviewed (for counters elsewhere). */
  readonly changed = output();

  protected readonly t = t;
  protected readonly kindLabel = kindLabel;
  protected readonly scopeFilterLabel = scopeFilterLabel;
  protected readonly statusLabel = statusLabel;
  protected readonly kinds = KnowledgeKind.options;
  protected readonly statuses = KnowledgeStatus.options;
  protected readonly scopes = SCOPE_FILTERS;

  protected readonly search = signal("");
  protected readonly kind = signal<KnowledgeKind | "">("");
  protected readonly status = signal<KnowledgeStatus | "">("");
  protected readonly scope = signal<KnowledgeScopeFilter>("all");
  protected readonly entries = signal<readonly KnowledgeEntry[] | undefined>(undefined);
  protected readonly total = signal(0);
  protected readonly loadError = signal<string | null>(null);
  protected readonly loadingMore = signal(false);
  protected readonly creating = signal(false);
  protected readonly flaggedOnly = signal(false);
  private readonly detail = viewChild(KnowledgeDetail);
  private readonly searches = new Subject<string>();
  private readonly reloads = new Subject<void>();

  protected readonly filtered = computed(() => this.search().trim() !== "" || this.kind() !== "" || this.status() !== "" || this.scope() !== "all" || this.flaggedOnly());
  protected readonly emptyText = computed(() => this.emptyMessage() ?? (this.base().kind === "project" ? t("knowledge.list.empty") : t("knowledge.list.emptyBase")));

  ngOnInit(): void {
    this.searches
      .pipe(debounceTime(SEARCH_DEBOUNCE_MS), distinctUntilChanged(), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.load(true);
      });
    this.reloads.pipe(debounceTime(RELOAD_DEBOUNCE_MS), takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.load(false);
      this.detail()?.reload();
    });
    // Others (people, agents, the scan) change the knowledge: refresh the list and the open entry.
    this.stream.events
      .pipe(
        filter((event) => event.type === "knowledgeChanged" && (this.base().kind !== "project" || event.projectId === this.projectIdOf(this.base()))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.reloads.next();
      });
    this.flaggedOnly.set(this.startFlagged());
    this.load(true);
  }

  private projectIdOf(base: KnowledgeBase): string | null {
    return base.kind === "project" ? base.projectId : null;
  }

  private query(offset: number, limit: number): KnowledgeQuery {
    const kind = this.kind();
    const status = this.status();
    return { q: this.search(), ...(kind === "" ? {} : { kind }), ...(status === "" ? {} : { status }), scope: this.scope(), limit, offset };
  }

  /** Loads the first page (`reset`) or reloads as many entries as are shown, without flicker. */
  private load(reset: boolean): void {
    if (this.flaggedOnly()) {
      this.loadFlagged();
      return;
    }
    const shown = this.entries()?.length ?? 0;
    const limit = reset ? PAGE_SIZE : Math.min(MAX_PAGE, Math.max(PAGE_SIZE, shown));
    this.api
      .list(this.base(), this.query(0, limit))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.entries.set(response.entries);
          this.total.set(response.total);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("knowledge.list.loadFailed")));
        },
      });
  }

  /** Flags have no server filter: the approved entries are read page by page and the flagged ones kept. */
  private loadFlagged(): void {
    const page = (offset: number): Observable<FlagScan> =>
      this.api.list(this.base(), { ...this.query(offset, MAX_PAGE), status: "approved" }).pipe(
        map((response) => ({ flagged: response.entries.filter((entry) => entry.flaggedAt !== null), next: offset + MAX_PAGE < Math.min(response.total, FLAG_SCAN_MAX) ? offset + MAX_PAGE : null })),
      );
    const start: FlagScan = { flagged: [], next: 0 };
    of(start)
      .pipe(
        expand((state) => (state.next === null ? [] : page(state.next).pipe(map((result) => ({ flagged: [...state.flagged, ...result.flagged], next: result.next }))))),
        last(),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (result) => {
          this.entries.set(result.flagged);
          this.total.set(result.flagged.length);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("knowledge.list.loadFailed")));
        },
      });
  }

  protected onFlagged(event: Event): void {
    const target = event.target;
    this.flaggedOnly.set(target instanceof HTMLInputElement && target.checked);
    this.load(true);
  }

  protected loadMore(): void {
    const current = this.entries() ?? [];
    this.loadingMore.set(true);
    this.api
      .list(this.base(), this.query(current.length, PAGE_SIZE))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.loadingMore.set(false);
          const known = new Set(current.map((entry) => entry.id));
          this.entries.set([...current, ...response.entries.filter((entry) => !known.has(entry.id))]);
          this.total.set(response.total);
        },
        error: (error: unknown) => {
          this.loadingMore.set(false);
          this.loadError.set(apiErrorMessage(error, t("knowledge.list.loadFailed")));
        },
      });
  }

  protected onSearch(event: Event): void {
    const target = event.target;
    const value = target instanceof HTMLInputElement ? target.value : "";
    this.search.set(value);
    this.searches.next(value.trim());
  }

  protected onKind(event: Event): void {
    const parsed = KnowledgeKind.safeParse(selectValue(event));
    this.kind.set(parsed.success ? parsed.data : "");
    this.load(true);
  }

  protected onStatus(event: Event): void {
    const parsed = KnowledgeStatus.safeParse(selectValue(event));
    this.status.set(parsed.success ? parsed.data : "");
    this.load(true);
  }

  protected onScope(event: Event): void {
    const choice = SCOPE_FILTERS.find((candidate) => candidate === selectValue(event));
    this.scope.set(choice ?? "all");
    this.load(true);
  }

  protected kindVariant(entry: KnowledgeEntry): PillVariant {
    return KIND_VARIANT[entry.kind];
  }

  protected statusVariant(entry: KnowledgeEntry): PillVariant {
    return STATUS_VARIANT[entry.status];
  }

  protected scopeOf(entry: KnowledgeEntry): string | undefined {
    return scopeLabel(entry, this.base());
  }

  protected actorName(entry: KnowledgeEntry): string {
    return actorName(entry.createdBy);
  }

  protected dateOf(value: KnowledgeEntry | string): string {
    return formatDate(typeof value === "string" ? value : value.updatedAt, { dateStyle: "medium" });
  }

  /** The first lines of the Markdown text as plain text for the row. */
  protected excerpt(entry: KnowledgeEntry): string {
    return entry.body
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[#>*_`|-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);
  }

  protected onDetailChanged(detail: KnowledgeEntryDetail): void {
    this.entries.update((list) => list?.map((entry) => (entry.id === detail.id ? { ...entry, ...detail } : entry)));
    this.changed.emit();
    this.load(false);
  }

  protected onCreated(detail: KnowledgeEntryDetail): void {
    this.creating.set(false);
    this.changed.emit();
    this.load(true);
    this.entrySelect.emit(detail.id);
  }
}

function selectValue(event: Event): string {
  const target = event.target;
  return target instanceof HTMLSelectElement ? target.value : "";
}
