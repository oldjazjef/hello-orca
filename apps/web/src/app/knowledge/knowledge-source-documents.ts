import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, type OnInit, output, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  type ConnectorSource,
  type KnowledgeDocumentDetail,
  type KnowledgeDocumentState,
  type KnowledgeDocumentSummary,
  type KnowledgeEntry,
  type KnowledgeEntryDetail,
} from "@orca/protocol";
import { catchError, debounceTime, distinctUntilChanged, forkJoin, map, type Observable, of, Subject } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { RichText } from "../chat/rich-text";
import { formatDateTime, formatNumber, t } from "../i18n/i18n";
import { Pill, type PillVariant } from "../ui/pill";
import { KnowledgeApi } from "./knowledge-api";
import { KnowledgeConnectorsApi } from "./knowledge-connectors-api";
import { kindLabel } from "./knowledge-labels";
import { documentStateLabel } from "./knowledge-source-model";

const PAGE_SIZE = 30;
const SEARCH_DEBOUNCE_MS = 300;
/** How many entries are checked when looking for the entries a document produced. */
const RELATED_SCAN_MAX = 60;
const STATES: readonly KnowledgeDocumentState[] = ["new", "changed", "extracted", "removed"];

const STATE_VARIANT: Readonly<Record<KnowledgeDocumentState, PillVariant>> = { new: "info", changed: "warning", extracted: "success", removed: "neutral" };

/**
 * The documents of the project's sources: list with search, state and source filter, and the viewer for one document
 * (Markdown or plain text, link to the original, and the entries that came from it).
 */
@Component({
  selector: "orca-knowledge-source-documents",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Pill, RichText],
  host: { "[class.has-detail]": "docId() !== null" },
  template: `
    <div class="list-col">
      <div class="section-head">
        <div>
          <h2 id="knowledge-documents-heading">{{ t("knowledge.connectors.documents.heading") }}</h2>
          <p class="hint">{{ t("knowledge.connectors.documents.description") }}</p>
        </div>
        <button type="button" class="btn" (click)="back.emit()" data-testid="documents-back">{{ t("knowledge.connectors.documents.back") }}</button>
      </div>
      <div class="filters" role="search">
        <input type="search" class="search" [attr.aria-label]="t('knowledge.connectors.documents.search')" [attr.placeholder]="t('knowledge.connectors.documents.search')" [value]="search()" (input)="onSearch($event)" autocomplete="off" data-testid="documents-search" />
        <select [attr.aria-label]="t('knowledge.connectors.documents.sourceFilter')" (change)="onSource($event)" data-testid="documents-source">
          <option value="" [selected]="sourceId() === null">{{ t("knowledge.connectors.documents.allSources") }}</option>
          @for (source of sources(); track source.id) {
            <option [value]="source.id" [selected]="sourceId() === source.id">{{ source.name }}</option>
          }
        </select>
        <select [attr.aria-label]="t('knowledge.connectors.documents.stateFilter')" (change)="onState($event)" data-testid="documents-state">
          <option value="" [selected]="state() === ''">{{ t("knowledge.connectors.documents.allStates") }}</option>
          @for (option of states; track option) {
            <option [value]="option" [selected]="state() === option">{{ stateText(option) }}</option>
          }
        </select>
      </div>
      @if (loadError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
      @if (documents(); as list) {
        @if (list.length === 0) {
          <p class="hint card card--dashed" data-testid="documents-empty">{{ filtered() ? t("knowledge.list.emptyFiltered") : t("knowledge.connectors.documents.empty") }}</p>
        } @else {
          <ul class="rows" aria-labelledby="knowledge-documents-heading" data-testid="documents-list">
            @for (document of list; track document.id) {
              <li>
                <button type="button" class="row" [class.selected]="document.id === docId()" [attr.aria-current]="document.id === docId() ? 'true' : null" (click)="docSelect.emit(document.id)" data-testid="documents-row">
                  <span class="row-badges">
                    <orca-pill [variant]="stateVariant(document.state)">{{ stateText(document.state) }}</orca-pill>
                    <orca-pill>{{ document.sourceName }}</orca-pill>
                  </span>
                  <span class="row-title">{{ document.title }}</span>
                  @if (document.snippet; as snippet) {
                    <span class="row-body">{{ snippet }}</span>
                  }
                  <span class="row-meta hint">{{ t("knowledge.connectors.documents.meta", { chars: number(document.chars), date: date(document.changedAt) }) }}</span>
                </button>
              </li>
            }
          </ul>
          <div class="more">
            <span class="hint">{{ t("knowledge.list.total", { shown: list.length, total: total() }) }}</span>
            @if (list.length < total()) {
              <button type="button" class="btn btn-sm" [disabled]="loadingMore()" (click)="loadMore()">{{ loadingMore() ? t("knowledge.list.loadingMore") : t("knowledge.list.loadMore") }}</button>
            }
          </div>
        }
      } @else if (loadError() === null) {
        <p class="hint" role="status">{{ t("knowledge.list.loading") }}</p>
      }
    </div>

    @if (docId(); as id) {
      <aside class="detail-col" [attr.aria-label]="t('knowledge.connectors.documents.viewer')" data-testid="document-viewer">
        <header class="head">
          <button type="button" class="btn btn-ghost btn-sm" (click)="docSelect.emit(null)" data-testid="document-close">{{ t("knowledge.detail.close") }}</button>
        </header>
        @if (viewError(); as message) {
          <p class="field-error" role="alert">{{ message }}</p>
        } @else if (document(); as doc) {
          <div class="body">
            <div class="row-badges">
              <orca-pill [variant]="stateVariant(doc.state)">{{ stateText(doc.state) }}</orca-pill>
              <orca-pill>{{ doc.sourceName }}</orca-pill>
              <orca-pill>{{ doc.mime }}</orca-pill>
            </div>
            <h3 class="title" data-testid="document-title">{{ doc.title }}</h3>
            @if (doc.url; as url) {
              <a class="original" [href]="url" target="_blank" rel="noopener noreferrer" data-testid="document-original">{{ t("knowledge.connectors.documents.openOriginal") }} ↗</a>
            }
            <p class="hint meta">
              {{ t("knowledge.connectors.documents.changed", { date: dateTime(doc.changedAt) }) }}
              @if (doc.sourceUpdatedAt; as updated) {
                · {{ t("knowledge.connectors.documents.sourceUpdated", { date: dateTime(updated) }) }}
              }
              · {{ t("knowledge.connectors.documents.size", { chars: number(doc.chars), chunks: doc.chunkCount }) }}
            </p>
            @if (doc.metadata.labels.length > 0) {
              <ul class="tags">
                @for (label of doc.metadata.labels; track label) {
                  <li class="tag">{{ label }}</li>
                }
              </ul>
            }
            @if (isMarkdown(doc)) {
              <orca-rich-text class="content" [text]="doc.content" data-testid="document-content" />
            } @else {
              <pre class="plain" data-testid="document-content">{{ doc.content }}</pre>
            }

            <section class="block">
              <h4>{{ t("knowledge.connectors.documents.entries") }}</h4>
              @if (related().loading) {
                <p class="hint">{{ t("knowledge.list.loading") }}</p>
              } @else if (related().entries.length === 0) {
                <p class="hint" data-testid="document-no-entries">{{ doc.extractedAt === null ? t("knowledge.connectors.documents.notExtracted") : t("knowledge.connectors.documents.noEntries") }}</p>
              } @else {
                <ul class="entries" data-testid="document-entries">
                  @for (entry of related().entries; track entry.id) {
                    <li>
                      <button type="button" class="link-button" (click)="openEntry.emit(entry.id)" data-testid="document-entry">{{ entry.title }}</button>
                      <orca-pill>{{ kind(entry) }}</orca-pill>
                    </li>
                  }
                </ul>
              }
            </section>
          </div>
        } @else {
          <p class="hint" role="status">{{ t("knowledge.detail.loading") }}</p>
        }
      </aside>
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: calc(var(--spacing) * 6);
      align-items: start;
    }
    :host(.has-detail) {
      grid-template-columns: minmax(0, 1fr) minmax(0, 34rem);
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
    .head {
      display: flex;
      justify-content: flex-end;
      padding-block-end: calc(var(--spacing) * 2);
    }
    .body {
      display: grid;
      gap: calc(var(--spacing) * 3);
      min-inline-size: 0;
    }
    .title {
      font-size: var(--text-lg);
      overflow-wrap: anywhere;
    }
    .meta {
      margin: 0;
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
    .original {
      justify-self: start;
      font-weight: 600;
    }
    .tags {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 1.5);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .tag {
      padding: 0 calc(var(--spacing) * 2);
      border-radius: var(--pill-radius);
      background: var(--muted);
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .content,
    .plain {
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--background);
      max-block-size: 24rem;
      overflow: auto;
    }
    .plain {
      margin: 0;
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .block {
      display: grid;
      gap: calc(var(--spacing) * 2);
      padding-block-start: calc(var(--spacing) * 3);
      border-block-start: var(--border-width) solid var(--border);
    }
    .block h4 {
      font-size: var(--text-sm);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted-foreground);
    }
    .entries {
      display: grid;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .entries li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .link-button {
      padding: 0;
      border: 0;
      background: none;
      color: var(--primary);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .link-button:hover {
      text-decoration: underline;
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
})
export class KnowledgeSourceDocuments implements OnInit {
  private readonly connectors = inject(KnowledgeConnectorsApi);
  private readonly knowledge = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly sources = input.required<readonly ConnectorSource[]>();
  readonly sourceId = input<string | null>(null);
  readonly docId = input<string | null>(null);
  /** Changes when sources changed on the server: the list reloads. */
  readonly refreshTick = input(0);

  readonly sourceChange = output<string | null>();
  readonly docSelect = output<string | null>();
  readonly openEntry = output<string>();
  readonly back = output();

  protected readonly t = t;
  protected readonly states = STATES;
  protected readonly search = signal("");
  protected readonly state = signal<KnowledgeDocumentState | "">("");
  protected readonly documents = signal<readonly KnowledgeDocumentSummary[] | undefined>(undefined);
  protected readonly total = signal(0);
  protected readonly loadError = signal<string | null>(null);
  protected readonly loadingMore = signal(false);
  protected readonly document = signal<KnowledgeDocumentDetail | undefined>(undefined);
  protected readonly viewError = signal<string | null>(null);
  protected readonly related = signal<{ readonly loading: boolean; readonly entries: readonly KnowledgeEntry[] }>({ loading: false, entries: [] });
  protected readonly filtered = computed(() => this.search().trim() !== "" || this.state() !== "" || this.sourceId() !== null);
  private readonly searches = new Subject<string>();
  /** Details of the entries checked so far (sources are only in the detail), for finding what a document produced. */
  private entryDetails: ReadonlyMap<string, KnowledgeEntryDetail> | undefined;

  constructor() {
    effect(() => {
      this.sourceId();
      this.refreshTick();
      untracked(() => {
        this.load(true);
      });
    });
    effect(() => {
      const id = this.docId();
      untracked(() => {
        this.openDocument(id);
      });
    });
  }

  ngOnInit(): void {
    this.searches.pipe(debounceTime(SEARCH_DEBOUNCE_MS), distinctUntilChanged(), takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.load(true);
    });
  }

  private query(offset: number, limit: number) {
    const state = this.state();
    const sourceId = this.sourceId();
    return { q: this.search(), ...(state === "" ? {} : { state }), ...(sourceId === null ? {} : { sourceId }), limit, offset };
  }

  private load(reset: boolean): void {
    const shown = this.documents()?.length ?? 0;
    const limit = reset ? PAGE_SIZE : Math.min(100, Math.max(PAGE_SIZE, shown));
    this.connectors
      .listDocuments(this.workspaceId(), this.projectId(), this.query(0, limit))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.documents.set(response.documents);
          this.total.set(response.total);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("knowledge.connectors.documents.loadFailed")));
        },
      });
  }

  protected loadMore(): void {
    const current = this.documents() ?? [];
    this.loadingMore.set(true);
    this.connectors
      .listDocuments(this.workspaceId(), this.projectId(), this.query(current.length, PAGE_SIZE))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.loadingMore.set(false);
          const known = new Set(current.map((document) => document.id));
          this.documents.set([...current, ...response.documents.filter((document) => !known.has(document.id))]);
          this.total.set(response.total);
        },
        error: (error: unknown) => {
          this.loadingMore.set(false);
          this.loadError.set(apiErrorMessage(error, t("knowledge.connectors.documents.loadFailed")));
        },
      });
  }

  private openDocument(id: string | null): void {
    this.document.set(undefined);
    this.viewError.set(null);
    this.related.set({ loading: false, entries: [] });
    if (id === null) {
      return;
    }
    this.connectors
      .getDocument(this.workspaceId(), this.projectId(), id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (document) => {
          this.document.set(document);
          this.findEntries(document);
        },
        error: (error: unknown) => {
          this.viewError.set(apiErrorMessage(error, t("knowledge.connectors.documents.viewFailed")));
        },
      });
  }

  /**
   * The entries that came from a document: their source has the kind `document` and the reference `sourceId:externalId`.
   * The list does not carry sources, so the details of the project's entries are read once (at most `RELATED_SCAN_MAX`).
   */
  private findEntries(document: KnowledgeDocumentDetail): void {
    const ref = `${document.sourceId}:${document.externalId}`;
    const match = (details: ReadonlyMap<string, KnowledgeEntryDetail>): readonly KnowledgeEntry[] =>
      [...details.values()].filter((entry) => entry.sources.some((source) => source.kind === "document" && source.ref === ref));
    if (this.entryDetails !== undefined) {
      this.related.set({ loading: false, entries: match(this.entryDetails) });
      return;
    }
    this.related.set({ loading: true, entries: [] });
    const base = { kind: "project", workspaceId: this.workspaceId(), projectId: this.projectId() } as const;
    this.knowledge
      .list(base, { scope: "own", limit: 100 })
      .pipe(
        map((response) => response.entries.filter((entry) => entry.sourceCount > 0).slice(0, RELATED_SCAN_MAX)),
        // Without a result the details of entries simply do not show here.
        catchError((): Observable<readonly KnowledgeEntry[]> => of([])),
      )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((entries) => {
        if (entries.length === 0) {
          this.entryDetails = new Map();
          this.related.set({ loading: false, entries: [] });
          return;
        }
        forkJoin(entries.map((entry) => this.knowledge.get(base, entry.id).pipe(catchError(() => of(undefined)))))
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe((details) => {
            this.entryDetails = new Map(details.flatMap((detail) => (detail === undefined ? [] : [[detail.id, detail] as const])));
            if (this.document()?.id === document.id) {
              this.related.set({ loading: false, entries: match(this.entryDetails) });
            }
          });
      });
  }

  protected stateText(state: KnowledgeDocumentState): string {
    return documentStateLabel(state);
  }

  protected stateVariant(state: KnowledgeDocumentState): PillVariant {
    return STATE_VARIANT[state];
  }

  protected isMarkdown(document: KnowledgeDocumentDetail): boolean {
    return document.mime.includes("markdown") || document.mime.includes("html");
  }

  protected kind(entry: KnowledgeEntry): string {
    return kindLabel(entry.kind);
  }

  protected number(value: number): string {
    return formatNumber(value);
  }

  protected date(iso: string): string {
    return formatDateTime(iso, { dateStyle: "medium" });
  }

  protected dateTime(iso: string): string {
    return formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" });
  }

  protected onSearch(event: Event): void {
    const target = event.target;
    const value = target instanceof HTMLInputElement ? target.value : "";
    this.search.set(value);
    this.searches.next(value.trim());
  }

  protected onState(event: Event): void {
    const target = event.target;
    const value = target instanceof HTMLSelectElement ? target.value : "";
    this.state.set(STATES.find((candidate) => candidate === value) ?? "");
    this.load(true);
  }

  protected onSource(event: Event): void {
    const target = event.target;
    const value = target instanceof HTMLSelectElement ? target.value : "";
    this.sourceChange.emit(value === "" ? null : value);
  }
}
