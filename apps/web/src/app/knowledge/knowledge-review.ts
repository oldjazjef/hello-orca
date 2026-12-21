import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { KnowledgeEntry, KnowledgeEntryDetail } from "@orca/protocol";
import { debounceTime, filter, Subject, switchMap } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { RichText } from "../chat/rich-text";
import { formatDate, t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";
import { Pill, type PillVariant } from "../ui/pill";
import { type KnowledgeBase, KnowledgeApi } from "./knowledge-api";
import { KnowledgeEntryDialog } from "./knowledge-entry-dialog";
import { actorName, KIND_VARIANT, kindLabel, type KnowledgeRights, sourceKindLabel, STATUS_VARIANT, statusLabel } from "./knowledge-labels";
import { KnowledgeMergeDialog } from "./knowledge-merge-dialog";
import { KnowledgeRejectDialog } from "./knowledge-reject-dialog";

const SIMILAR_LIMIT = 4;

/** Search text for similar entries: the significant words of the title joined by "or" (a plain title would need every word). */
export function similarQuery(title: string): string {
  const words = [...new Set(title.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])].slice(0, 6);
  return words.length === 0 ? title : words.join(" or ");
}

/** One proposal in the review queue: content, source excerpt, similar entries and the review actions. */
@Component({
  selector: "orca-knowledge-review-card",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Pill, RichText, KnowledgeEntryDialog, KnowledgeRejectDialog, KnowledgeMergeDialog],
  template: `
    <article class="card" [class.selected]="selected()" data-testid="knowledge-review-card">
      <div class="top">
        <input
          type="checkbox"
          class="pick"
          [checked]="selected()"
          [disabled]="!rights().canReview"
          [attr.aria-label]="t('knowledge.review.selectEntry', { title: entry().title })"
          (change)="selectedChange.emit(!selected())"
          data-testid="knowledge-review-select"
        />
        <div class="head">
          <div class="badges">
            <orca-pill [variant]="kindVariant()">{{ kindLabel() }}</orca-pill>
            <orca-pill variant="warning" class="dashed">{{ statusLabel(entry().status) }}</orca-pill>
          </div>
          <h3 class="title">{{ entry().title }}</h3>
          <p class="hint">{{ t("knowledge.review.proposedBy", { name: proposer(), date: date() }) }}</p>
        </div>
      </div>

      @if (entry().body.trim() !== "") {
        <orca-rich-text class="text" [text]="entry().body" [maxLines]="8" />
      }

      <div class="cols">
        <section class="col" [attr.aria-label]="t('knowledge.review.source')">
          <h4>{{ t("knowledge.review.source") }}</h4>
          @if (detail(); as loaded) {
            @for (source of loaded.sources.slice(0, 2); track source.id) {
              <p class="source">
                <orca-pill>{{ sourceKind(source.kind) }}</orca-pill>
                <span class="source-ref">{{ source.ref }}</span>
              </p>
              @if (source.excerpt; as excerpt) {
                <blockquote class="excerpt">{{ excerpt }}</blockquote>
              }
            } @empty {
              <p class="hint">{{ t("knowledge.review.noSource") }}</p>
            }
          } @else {
            <p class="hint">…</p>
          }
        </section>
        <section class="col" [attr.aria-label]="t('knowledge.review.similar')">
          <h4>{{ t("knowledge.review.similar") }}</h4>
          @if (similar(); as list) {
            <ul class="similar" data-testid="knowledge-review-similar">
              @for (other of list; track other.id) {
                <li>
                  <orca-pill [variant]="statusVariant(other)">{{ statusLabel(other.status) }}</orca-pill>
                  <span class="similar-title">{{ other.title }}</span>
                </li>
              } @empty {
                <li class="hint">{{ t("knowledge.review.similarNone") }}</li>
              }
            </ul>
          } @else {
            <p class="hint">{{ t("knowledge.review.similarLoading") }}</p>
          }
        </section>
      </div>

      @if (rights().canReview) {
        <div class="actions">
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="approve()" data-testid="knowledge-review-approve">{{ t("knowledge.review.approve") }}</button>
          <button type="button" class="btn" (click)="dialog.set('edit')" data-testid="knowledge-review-edit">{{ t("knowledge.review.edit") }}</button>
          <button type="button" class="btn" (click)="dialog.set('reject')" data-testid="knowledge-review-reject">{{ t("knowledge.review.reject") }}</button>
          <button type="button" class="btn" (click)="dialog.set('merge')" data-testid="knowledge-review-merge">{{ t("knowledge.review.merge") }}</button>
        </div>
      }
      @if (error(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
    </article>
    @switch (dialog()) {
      @case ("edit") {
        <orca-knowledge-entry-dialog [base]="base()" mode="approve" [entry]="entry()" (saved)="finish()" (closed)="dialog.set(null)" />
      }
      @case ("reject") {
        <orca-knowledge-reject-dialog [base]="base()" [entryId]="entry().id" [title]="entry().title" (rejected)="finish()" (closed)="dialog.set(null)" />
      }
      @case ("merge") {
        <orca-knowledge-merge-dialog [base]="base()" [entryId]="entry().id" [title]="entry().title" (merged)="finish()" (closed)="dialog.set(null)" />
      }
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .card {
      display: grid;
      gap: calc(var(--spacing) * 3);
      padding: calc(var(--spacing) * 4) calc(var(--spacing) * 5);
      border: var(--border-width) dashed var(--input);
      border-radius: var(--card-radius);
      background: color-mix(in oklch, var(--muted) 70%, var(--card));
    }
    .card.selected {
      border-color: var(--primary);
    }
    .top {
      display: flex;
      gap: calc(var(--spacing) * 3);
      align-items: flex-start;
    }
    .pick {
      margin-block-start: calc(var(--spacing) * 1);
      flex: none;
    }
    .head {
      display: grid;
      gap: calc(var(--spacing) * 1);
      min-inline-size: 0;
    }
    .badges {
      display: flex;
      gap: calc(var(--spacing) * 1.5);
      flex-wrap: wrap;
    }
    .title {
      font-size: var(--text-lg);
      overflow-wrap: anywhere;
    }
    .text {
      display: block;
    }
    .cols {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
      gap: calc(var(--spacing) * 4);
    }
    .col {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      align-content: start;
      min-inline-size: 0;
    }
    .col h4 {
      font-size: var(--text-xs);
      color: var(--muted-foreground);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .source {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      margin: 0;
    }
    .source-ref {
      overflow-wrap: anywhere;
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      color: var(--muted-foreground);
    }
    .excerpt {
      margin: 0;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 3);
      border-inline-start: calc(var(--border-width) * 3) solid var(--border);
      color: var(--muted-foreground);
      font-size: var(--text-sm);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .similar {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .similar li {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      min-inline-size: 0;
    }
    .similar-title {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
  `,
})
export class KnowledgeReviewCard implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly base = input.required<KnowledgeBase>();
  readonly rights = input.required<KnowledgeRights>();
  readonly entry = input.required<KnowledgeEntry>();
  readonly selected = input(false);
  readonly selectedChange = output<boolean>();
  /** The proposal was approved, rejected or merged and leaves the queue. */
  readonly done = output();

  protected readonly t = t;
  protected readonly statusLabel = statusLabel;
  protected readonly detail = signal<KnowledgeEntryDetail | undefined>(undefined);
  protected readonly similar = signal<readonly KnowledgeEntry[] | undefined>(undefined);
  protected readonly dialog = signal<"edit" | "reject" | "merge" | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    const entry = this.entry();
    this.api
      .get(this.base(), entry.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (detail) => {
          this.detail.set(detail);
        },
        error: () => {
          this.detail.set({ ...entry, sources: [], edgesOut: [], edgesIn: [], history: [] });
        },
      });
    this.api
      .list(this.base(), { q: similarQuery(entry.title), scope: "all", limit: SIMILAR_LIMIT + 6 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.similar.set(response.entries.filter((other) => other.id !== entry.id && other.status !== "rejected" && other.status !== "superseded").slice(0, SIMILAR_LIMIT));
        },
        error: () => {
          this.similar.set([]);
        },
      });
  }

  protected kindLabel(): string {
    return kindLabel(this.entry().kind);
  }

  protected kindVariant(): PillVariant {
    return KIND_VARIANT[this.entry().kind];
  }

  protected statusVariant(entry: KnowledgeEntry): PillVariant {
    return STATUS_VARIANT[entry.status];
  }

  protected sourceKind(kind: Parameters<typeof sourceKindLabel>[0]): string {
    return sourceKindLabel(kind);
  }

  protected proposer(): string {
    return actorName(this.entry().createdBy);
  }

  protected date(): string {
    return formatDate(this.entry().createdAt, { dateStyle: "medium" });
  }

  protected approve(): void {
    this.busy.set(true);
    this.error.set(null);
    this.api
      .approve(this.base(), this.entry().id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.done.emit();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.review.actionFailed")));
        },
      });
  }

  protected finish(): void {
    this.dialog.set(null);
    this.done.emit();
  }
}

/**
 * The review queue of a project: proposed entries with their source and similar existing entries; approve, change and
 * approve, reject with a reason, merge into a similar entry, or approve several at once.
 */
@Component({
  selector: "orca-knowledge-review",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [KnowledgeReviewCard],
  template: `
    <section class="stack" aria-labelledby="knowledge-review-heading" data-testid="knowledge-review">
      <div class="section-head">
        <div>
          <h2 id="knowledge-review-heading">{{ t("knowledge.review.heading") }}</h2>
          <p class="hint">{{ t("knowledge.review.description") }}</p>
        </div>
        @if (rights().canReview && entries().length > 0) {
          <div class="bulk">
            <label class="checkbox">
              <input type="checkbox" [checked]="allSelected()" (change)="toggleAll()" data-testid="knowledge-review-select-all" />
              {{ t("knowledge.review.selectAll") }}
            </label>
            <button type="button" class="btn btn-primary" [disabled]="selected().size === 0 || busy()" (click)="approveSelected()" data-testid="knowledge-review-bulk">
              {{ t("knowledge.review.approveSelected") }}
              @if (selected().size > 0) {
                ({{ selected().size }})
              }
            </button>
          </div>
        }
      </div>
      @if (!rights().canReview) {
        <p class="hint card card--dashed">{{ t("knowledge.review.noRights") }}</p>
      }
      @if (message(); as text) {
        <p class="notice" role="status" data-testid="knowledge-review-result">{{ text }}</p>
      }
      @if (loadError(); as text) {
        <p class="field-error" role="alert">{{ text }}</p>
      }
      @if (flagged().length > 0) {
        <section class="flagged" aria-labelledby="knowledge-flagged-heading" data-testid="knowledge-review-flagged">
          <h3 id="knowledge-flagged-heading">{{ t("knowledge.flag.reviewHeading", { count: flagged().length }) }}</h3>
          <p class="hint">{{ t("knowledge.flag.reviewText") }}</p>
          <ul class="flagged-list">
            @for (entry of flagged(); track entry.id) {
              <li class="flagged-item" data-testid="knowledge-review-flagged-item">
                <button type="button" class="flagged-title" (click)="openEntry.emit(entry.id)">{{ entry.title }}</button>
                <p class="flagged-reason">
                  <strong>{{ t("knowledge.flag.since", { date: date(entry.flaggedAt) }) }}</strong>
                  {{ entry.flaggedReason }}
                </p>
                @if (rights().canReview) {
                  <div class="inline-actions">
                    <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="stillValid(entry)" data-testid="knowledge-review-flag-valid">{{ t("knowledge.flag.stillValid") }}</button>
                    <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="markOutdated(entry)" data-testid="knowledge-review-flag-outdated">{{ t("knowledge.detail.markOutdated") }}</button>
                  </div>
                }
              </li>
            }
          </ul>
        </section>
      }
      @if (loaded()) {
        @if (entries().length === 0) {
          <p class="hint card card--dashed" data-testid="knowledge-review-empty">{{ t("knowledge.review.empty") }}</p>
        } @else {
          <ul class="queue" data-testid="knowledge-review-queue">
            @for (entry of entries(); track entry.id) {
              <li>
                <orca-knowledge-review-card
                  [base]="base()"
                  [rights]="rights()"
                  [entry]="entry"
                  [selected]="selected().has(entry.id)"
                  (selectedChange)="toggle(entry.id, $event)"
                  (done)="removed(entry.id)"
                />
              </li>
            }
          </ul>
          @if (entries().length < total()) {
            <button type="button" class="btn load-more" (click)="loadMore()" data-testid="knowledge-review-more">{{ t("knowledge.list.loadMore") }}</button>
          }
        }
      } @else if (loadError() === null) {
        <p class="hint" role="status">{{ t("knowledge.review.loading") }}</p>
      }
    </section>
  `,
  styles: `
    .bulk {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 4);
    }
    .queue {
      display: grid;
      gap: calc(var(--spacing) * 3);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .load-more {
      justify-self: start;
    }
    .flagged {
      display: grid;
      gap: calc(var(--spacing) * 3);
      padding: calc(var(--spacing) * 4) calc(var(--spacing) * 5);
      border: var(--border-width) solid color-mix(in oklch, var(--warning-fg) 40%, transparent);
      border-radius: var(--card-radius);
      background: var(--warning-bg);
      color: var(--warning-fg);
    }
    .flagged h3,
    .flagged p {
      margin: 0;
    }
    .flagged .hint {
      color: inherit;
      opacity: 0.85;
    }
    .flagged-list {
      display: grid;
      gap: calc(var(--spacing) * 3);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .flagged-item {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4);
      border-radius: var(--control-radius);
      background: var(--card);
      color: var(--card-foreground);
    }
    .flagged-title {
      justify-self: start;
      padding: 0;
      border: 0;
      background: none;
      color: var(--primary);
      font: inherit;
      font-weight: 600;
      text-align: start;
      cursor: pointer;
    }
    .flagged-title:hover {
      text-decoration: underline;
    }
    .flagged-reason {
      font-size: var(--text-sm);
      overflow-wrap: anywhere;
    }
  `,
})
export class KnowledgeReview implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);

  readonly base = input.required<KnowledgeBase>();
  readonly rights = input.required<KnowledgeRights>();
  /** Something was reviewed: the review count elsewhere is out of date. */
  readonly changed = output();
  /** An entry was picked (opens in the list). */
  readonly openEntry = output<string>();

  protected readonly t = t;
  protected readonly flagged = signal<readonly KnowledgeEntry[]>([]);
  protected readonly entries = signal<readonly KnowledgeEntry[]>([]);
  protected readonly total = signal(0);
  protected readonly loaded = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly selected = signal<ReadonlySet<string>>(new Set());
  protected readonly busy = signal(false);
  protected readonly message = signal<string | null>(null);
  protected readonly allSelected = computed(() => this.entries().length > 0 && this.entries().every((entry) => this.selected().has(entry.id)));
  private readonly reloads = new Subject<void>();

  ngOnInit(): void {
    this.reloads.pipe(debounceTime(400), takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.load();
    });
    this.stream.events
      .pipe(
        filter((event) => {
          const base = this.base();
          return event.type === "knowledgeChanged" && base.kind === "project" && event.projectId === base.projectId;
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.reloads.next();
      });
    this.load();
  }

  private load(): void {
    // Entries the maintenance flagged as probably outdated (the list has no filter for it, so approved entries are read and filtered).
    this.api
      .list(this.base(), { status: "approved", scope: "own", limit: 100 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.flagged.set(response.entries.filter((entry) => entry.flaggedAt !== null));
        },
        error: () => {
          this.flagged.set([]);
        },
      });
    this.api
      .list(this.base(), { status: "proposed", scope: "own", limit: 30 })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          // Keep the cards that are already shown (they hold their own state); only add new ones and drop gone ones.
          const known = new Map(this.entries().map((entry) => [entry.id, entry]));
          this.entries.set(response.entries.map((entry) => known.get(entry.id) ?? entry));
          this.total.set(response.total);
          this.loaded.set(true);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("knowledge.review.loadFailed")));
        },
      });
  }

  protected date(iso: string | null): string {
    return iso === null ? "" : formatDate(iso, { dateStyle: "medium" });
  }

  /** "Still valid": a flag goes away when the status changes, so the entry goes to "outdated" and straight back to "approved". */
  protected stillValid(entry: KnowledgeEntry): void {
    this.busy.set(true);
    this.api
      .update(this.base(), entry.id, { status: "outdated" })
      .pipe(
        switchMap(() => this.api.update(this.base(), entry.id, { status: "approved" })),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.flagged.update((list) => list.filter((other) => other.id !== entry.id));
          this.changed.emit();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.loadError.set(apiErrorMessage(error, t("knowledge.review.actionFailed")));
        },
      });
  }

  protected markOutdated(entry: KnowledgeEntry): void {
    this.busy.set(true);
    this.api
      .update(this.base(), entry.id, { status: "outdated" })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.flagged.update((list) => list.filter((other) => other.id !== entry.id));
          this.changed.emit();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.loadError.set(apiErrorMessage(error, t("knowledge.review.actionFailed")));
        },
      });
  }

  protected loadMore(): void {
    this.api
      .list(this.base(), { status: "proposed", scope: "own", limit: 30, offset: this.entries().length })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((response) => {
        const known = new Set(this.entries().map((entry) => entry.id));
        this.entries.update((list) => [...list, ...response.entries.filter((entry) => !known.has(entry.id))]);
        this.total.set(response.total);
      });
  }

  protected toggle(id: string, on: boolean): void {
    this.selected.update((current) => {
      const next = new Set(current);
      if (on) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  }

  protected toggleAll(): void {
    this.selected.set(this.allSelected() ? new Set() : new Set(this.entries().map((entry) => entry.id)));
  }

  protected removed(id: string): void {
    this.entries.update((list) => list.filter((entry) => entry.id !== id));
    this.total.update((count) => Math.max(0, count - 1));
    this.selected.update((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    this.changed.emit();
  }

  protected approveSelected(): void {
    const ids = [...this.selected()];
    if (ids.length === 0) {
      return;
    }
    this.busy.set(true);
    this.message.set(null);
    this.api
      .bulkApprove(this.base(), ids)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.busy.set(false);
          this.message.set(t("knowledge.review.bulkResult", { approved: result.approved, skipped: result.skipped }));
          this.selected.set(new Set());
          this.load();
          this.changed.emit();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.message.set(apiErrorMessage(error, t("knowledge.review.actionFailed")));
        },
      });
  }
}
