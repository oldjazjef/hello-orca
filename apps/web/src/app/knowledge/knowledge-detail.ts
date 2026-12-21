import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, output, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { KnowledgeEdgeKind, type KnowledgeEdgeEnd, type KnowledgeEntry, type KnowledgeEntryDetail, type KnowledgeHistoryEntry, type KnowledgeSource } from "@orca/protocol";
import { type Observable, switchMap } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { RichText } from "../chat/rich-text";
import { formatDate, formatDateTime, t } from "../i18n/i18n";
import { Pill, type PillVariant } from "../ui/pill";
import { type KnowledgeBase, KnowledgeApi } from "./knowledge-api";
import { KnowledgeBoardDialog } from "./knowledge-board-dialog";
import { KnowledgeEntryDialog } from "./knowledge-entry-dialog";
import {
  actorName,
  canEditEntry,
  confidentialityLabel,
  edgeLabel,
  isOwnEntry,
  KIND_VARIANT,
  kindLabel,
  type KnowledgeRights,
  scopeLabel,
  sourceKindLabel,
  sourceLink,
  type SourceLink,
  STATUS_VARIANT,
  statusLabel,
} from "./knowledge-labels";
import { KnowledgeMergeDialog } from "./knowledge-merge-dialog";
import { KnowledgePicker } from "./knowledge-picker";
import { KnowledgeTrace } from "./knowledge-trace";
import { KnowledgeRejectDialog } from "./knowledge-reject-dialog";

/** One line of the history: what happened, who did it, and the values before an edit. */
export interface HistoryLine {
  readonly id: string;
  readonly title: string;
  readonly meta: string;
  readonly note: string | null;
  readonly before: string | null;
}

/** Fields shown as "before" values of an edit (the snapshot holds the old values). */
export function snapshotFields(snapshot: KnowledgeHistoryEntry["snapshot"]): string | null {
  if (snapshot === null) {
    return null;
  }
  const names = Object.keys(snapshot).filter((key) => key !== "edge");
  return names.length === 0 ? null : names.join(", ");
}

/**
 * The entry as a panel: rendered Markdown text, sources with links, relations in both directions (with an
 * add-relation picker), the history and the actions the person may use (edit, approve, reject, merge, promote, outdated).
 */
@Component({
  selector: "orca-knowledge-detail",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, Pill, KnowledgeTrace, RichText, KnowledgePicker, KnowledgeEntryDialog, KnowledgeRejectDialog, KnowledgeMergeDialog, KnowledgeBoardDialog],
  template: `
    <header class="head">
      <button type="button" class="btn btn-ghost btn-sm close" (click)="closed.emit()" data-testid="knowledge-detail-close">{{ t("knowledge.detail.close") }}</button>
    </header>
    @if (loadError(); as message) {
      <p class="field-error" role="alert">{{ message }}</p>
    } @else if (entry(); as current) {
      <div class="body" data-testid="knowledge-detail">
        <div class="badges">
          <orca-pill [variant]="kindVariant(current)">{{ kindLabel(current) }}</orca-pill>
          <orca-pill [variant]="statusVariant(current)" [class.proposed]="current.status === 'proposed'">{{ statusLabel(current) }}</orca-pill>
          @if (scope(current); as label) {
            <orca-pill>{{ label }}</orca-pill>
          }
          @if (current.confidentiality !== "normal") {
            <orca-pill variant="neutral">{{ confidentialityLabel(current.confidentiality) }}</orca-pill>
          }
        </div>
        <h3 class="title" data-testid="knowledge-detail-title">{{ current.title }}</h3>
        @switch (current.status) {
          @case ("proposed") {
            <p class="banner banner--warning">{{ t("knowledge.detail.proposedBanner") }}</p>
          }
          @case ("rejected") {
            <p class="banner banner--danger">{{ t("knowledge.detail.rejectedBanner") }}</p>
          }
          @case ("outdated") {
            <p class="banner">{{ t("knowledge.detail.outdatedBanner") }}</p>
          }
          @case ("superseded") {
            <p class="banner">{{ t("knowledge.detail.supersededBy") }}</p>
          }
        }
        @if (current.flaggedAt !== null) {
          <div class="flag" role="status" data-testid="knowledge-detail-flag">
            <strong class="flag-title">{{ t("knowledge.flag.heading") }}</strong>
            @if (current.flaggedReason; as reason) {
              <p class="flag-reason" data-testid="knowledge-detail-flag-reason">{{ reason }}</p>
            }
            <p class="flag-date">{{ t("knowledge.flag.since", { date: date(current.flaggedAt) }) }}</p>
            @if (canReviewEntry(current)) {
              <div class="inline-actions">
                <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="dismissFlag(current)" data-testid="knowledge-flag-valid">{{ t("knowledge.flag.stillValid") }}</button>
                <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="setStatus(current, 'outdated')" data-testid="knowledge-flag-outdated">{{ t("knowledge.detail.markOutdated") }}</button>
                @if (canEdit(current)) {
                  <button type="button" class="btn btn-sm" (click)="dialog.set('edit')">{{ t("knowledge.detail.edit") }}</button>
                }
              </div>
            }
          </div>
        }
        @if (!own(current)) {
          <p class="hint">{{ t("knowledge.detail.readOnly", { origin: origin(current) }) }}</p>
        }

        @if (current.body.trim() !== "") {
          <orca-rich-text class="text" [text]="current.body" data-testid="knowledge-detail-body" />
        } @else {
          <p class="hint">{{ t("knowledge.detail.noBody") }}</p>
        }

        <p class="meta hint">
          {{ t("knowledge.list.by", { name: createdBy(current) }) }} · {{ t("knowledge.list.updated", { date: date(current.updatedAt) }) }}
          @if (current.confidence !== null) {
            · {{ t("knowledge.detail.confidence", { percent: percent(current.confidence) }) }}
          }
          @if (validity(current); as text) {
            · {{ text }}
          }
        </p>
        @if (current.tags.length > 0) {
          <ul class="tags" [attr.aria-label]="t('knowledge.detail.tags')">
            @for (tag of current.tags; track tag) {
              <li class="tag">{{ tag }}</li>
            }
          </ul>
        }

        @if (actions(current); as shown) {
          <div class="actions" data-testid="knowledge-detail-actions">
            @if (shown.approve) {
              <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="approve(current)" data-testid="knowledge-approve">{{ t("knowledge.detail.approve") }}</button>
            }
            @if (shown.edit) {
              <button type="button" class="btn" (click)="dialog.set('edit')" data-testid="knowledge-edit">{{ t("knowledge.detail.edit") }}</button>
            }
            @if (shown.reject) {
              <button type="button" class="btn" (click)="dialog.set('reject')" data-testid="knowledge-reject">{{ t("knowledge.detail.reject") }}</button>
            }
            @if (shown.merge) {
              <button type="button" class="btn" (click)="dialog.set('merge')" data-testid="knowledge-merge">{{ t("knowledge.detail.merge") }}</button>
            }
            @if (shown.outdated) {
              <button type="button" class="btn" [disabled]="busy()" (click)="setStatus(current, 'outdated')" data-testid="knowledge-outdated">{{ t("knowledge.detail.markOutdated") }}</button>
            }
            @if (shown.current) {
              <button type="button" class="btn" [disabled]="busy()" (click)="setStatus(current, 'approved')" data-testid="knowledge-current">{{ t("knowledge.detail.markCurrent") }}</button>
            }
            @if (shown.promoteWorkspace) {
              <button type="button" class="btn" [disabled]="busy()" (click)="promote(current, 'workspace')" data-testid="knowledge-promote-workspace">{{ t("knowledge.detail.promoteWorkspace") }}</button>
            }
            @if (shown.promoteInstance) {
              <button type="button" class="btn" [disabled]="busy()" (click)="promote(current, 'instance')" data-testid="knowledge-promote-instance">{{ t("knowledge.detail.promoteInstance") }}</button>
            }
            @if (project() && base().asOf === undefined) {
              <button type="button" class="btn" (click)="dialog.set('board')" data-testid="knowledge-place-board">{{ t("knowledge.board.button") }}</button>
            }
          </div>
        } @else if (project() && base().asOf === undefined) {
          <div class="actions" data-testid="knowledge-board-actions">
            <button type="button" class="btn" (click)="dialog.set('board')" data-testid="knowledge-place-board">{{ t("knowledge.board.button") }}</button>
          </div>
        }
        @if (actionError(); as message) {
          <p class="field-error" role="alert" data-testid="knowledge-action-error">{{ message }}</p>
        }

        <section class="block" aria-labelledby="knowledge-sources-heading">
          <h4 id="knowledge-sources-heading">{{ t("knowledge.detail.sources") }}</h4>
          <ul class="sources" data-testid="knowledge-sources">
            @for (source of current.sources; track source.id) {
              <li class="source">
                <span class="source-head">
                  <orca-pill>{{ sourceKindLabel(source) }}</orca-pill>
                  <span class="source-ref">{{ source.ref }}</span>
                  @if (linkOf(source); as link) {
                    @switch (link.kind) {
                      @case ("external") {
                        <a [href]="link.href" target="_blank" rel="noopener noreferrer">{{ link.href }}</a>
                      }
                      @case ("chat") {
                        @if (project(); as scope) {
                          <a [routerLink]="['/w', scope.workspaceId, 'p', scope.projectId]" [queryParams]="{ tab: 'chat', entry: null, view: null }" queryParamsHandling="merge" data-testid="knowledge-source-chat">{{ t("knowledge.detail.openInChat") }}</a>
                        }
                      }
                      @case ("reference") {
                        @if (project(); as scope) {
                          <a [routerLink]="['/w', scope.workspaceId, 'p', scope.projectId]" [queryParams]="{ tab: 'files', view: 'references', entry: null }" queryParamsHandling="merge" data-testid="knowledge-source-reference">{{ t("knowledge.detail.openReference") }}</a>
                        }
                      }
                      @case ("entry") {
                        <button type="button" class="link-button" (click)="openEntry.emit(link.entryId)" data-testid="knowledge-source-entry">{{ t("knowledge.detail.openEntry") }}</button>
                      }
                      @case ("job") {
                        @if (project(); as scope) {
                          <a [routerLink]="['/w', scope.workspaceId, 'p', scope.projectId]" [queryParams]="link.jobId === null ? { tab: 'jobs', entry: null, view: null } : { tab: 'chat', job: link.jobId, entry: null, view: null }" queryParamsHandling="merge" data-testid="knowledge-source-job">{{ t("knowledge.detail.openJob") }}</a>
                        }
                      }
                    }
                  }
                </span>
                @if (documentSourceId(source); as sourceId) {
                  @if (project(); as scope) {
                    <a [routerLink]="['/w', scope.workspaceId, 'p', scope.projectId]" [queryParams]="{ tab: 'knowledge', view: 'sources', source: sourceId, docs: '1', doc: null, entry: null }" queryParamsHandling="merge" data-testid="knowledge-source-document">{{ t("knowledge.connectors.documents.openSource") }}</a>
                  }
                }
                @if (source.excerpt; as excerpt) {
                  <blockquote class="excerpt">{{ excerpt }}</blockquote>
                }
              </li>
            } @empty {
              <li class="hint">{{ t("knowledge.detail.noSources") }}</li>
            }
          </ul>
        </section>

        @if (base().asOf === undefined && project(); as scope) {
          <orca-knowledge-trace [workspaceId]="scope.workspaceId" [projectId]="scope.projectId" [entryId]="current.id" [version]="current.updatedAt" (openEntry)="openEntry.emit($event)" />
        }

        <section class="block" aria-labelledby="knowledge-relations-heading">
          <div class="block-head">
            <h4 id="knowledge-relations-heading">{{ t("knowledge.detail.relations") }}</h4>
            @if (canRelate(current) && !relating()) {
              <button type="button" class="btn btn-sm" (click)="relating.set(true)" data-testid="knowledge-add-relation">{{ t("knowledge.detail.addRelation") }}</button>
            }
          </div>
          <ul class="relations" data-testid="knowledge-relations">
            @for (edge of current.edgesOut; track edge.edgeId) {
              <li>
                <span class="relation-kind">{{ edgeText(edge, "out") }}</span>
                <button type="button" class="link-button" (click)="openEntry.emit(edge.entryId)" data-testid="knowledge-relation-link">{{ edge.title }}</button>
                <orca-pill [variant]="edgeVariant(edge)">{{ edgeKind(edge) }}</orca-pill>
                @if (canRelate(current)) {
                  <button type="button" class="link-button remove" (click)="removeEdge(current, edge)" [attr.aria-label]="t('knowledge.detail.removeRelation')" [attr.title]="t('knowledge.detail.removeRelation')">×</button>
                }
              </li>
            }
            @for (edge of current.edgesIn; track edge.edgeId) {
              <li>
                <span class="relation-kind">{{ edgeText(edge, "in") }}</span>
                <button type="button" class="link-button" (click)="openEntry.emit(edge.entryId)" data-testid="knowledge-relation-link">{{ edge.title }}</button>
                <orca-pill [variant]="edgeVariant(edge)">{{ edgeKind(edge) }}</orca-pill>
                @if (canRelate(current)) {
                  <button type="button" class="link-button remove" (click)="removeEdge(current, edge)" [attr.aria-label]="t('knowledge.detail.removeRelation')" [attr.title]="t('knowledge.detail.removeRelation')">×</button>
                }
              </li>
            }
            @if (current.edgesOut.length === 0 && current.edgesIn.length === 0) {
              <li class="hint">{{ t("knowledge.detail.noRelations") }}</li>
            }
          </ul>
          @if (relating()) {
            <div class="relation-form card" data-testid="knowledge-relation-form">
              <label for="knowledge-relation-kind">{{ t("knowledge.detail.relationKind") }}</label>
              <select id="knowledge-relation-kind" (change)="setRelationKind($event)" data-testid="knowledge-relation-kind">
                @for (kind of edgeKinds; track kind) {
                  <option [value]="kind" [selected]="kind === relationKind()">{{ edgeKindOption(kind) }}</option>
                }
              </select>
              <orca-knowledge-picker [base]="base()" [label]="t('knowledge.detail.relationSearch')" [exclude]="[current.id]" [selectedId]="relationTarget()?.id ?? null" (picked)="relationTarget.set($event)" />
              @if (relationTarget(); as chosen) {
                <p class="chosen">{{ edgeLabel(relationKind(), "out") }} → {{ chosen.title }}</p>
              }
              <div class="inline-actions">
                <button type="button" class="btn btn-primary btn-sm" [disabled]="relationTarget() === null || busy()" (click)="addEdge(current)" data-testid="knowledge-relation-save">{{ t("knowledge.detail.relationAdd") }}</button>
                <button type="button" class="btn btn-ghost btn-sm" (click)="stopRelating()">{{ t("knowledge.form.cancel") }}</button>
              </div>
            </div>
          }
        </section>

        <section class="block" aria-labelledby="knowledge-history-heading">
          <h4 id="knowledge-history-heading">{{ t("knowledge.detail.history") }}</h4>
          <ol class="history" data-testid="knowledge-history">
            @for (line of history(); track line.id) {
              <li>
                <span class="history-title">{{ line.title }}</span>
                <span class="hint">{{ line.meta }}</span>
                @if (line.note; as note) {
                  <span class="history-note">{{ note }}</span>
                }
                @if (line.before; as before) {
                  <span class="hint">{{ t("knowledge.detail.historyBefore", { fields: before }) }}</span>
                }
              </li>
            } @empty {
              <li class="hint">{{ t("knowledge.detail.noHistory") }}</li>
            }
          </ol>
        </section>
      </div>

      @switch (dialog()) {
        @case ("edit") {
          <orca-knowledge-entry-dialog [base]="base()" mode="edit" [entry]="current" (saved)="updated($event)" (closed)="dialog.set(null)" />
        }
        @case ("reject") {
          <orca-knowledge-reject-dialog [base]="base()" [entryId]="current.id" [title]="current.title" (rejected)="updated($event)" (closed)="dialog.set(null)" />
        }
        @case ("merge") {
          <orca-knowledge-merge-dialog [base]="base()" [entryId]="current.id" [title]="current.title" (merged)="updated($event)" (closed)="dialog.set(null)" />
        }
        @case ("board") {
          @if (project(); as scope) {
            <orca-knowledge-board-dialog [workspaceId]="scope.workspaceId" [projectId]="scope.projectId" [entry]="current" (placed)="dialog.set(null)" (closed)="dialog.set(null)" />
          }
        }
      }
    } @else {
      <p class="hint" role="status">{{ t("knowledge.detail.loading") }}</p>
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      min-block-size: 0;
      min-inline-size: 0;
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
    .badges {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 1.5);
    }
    .proposed {
      outline: var(--border-width) dashed var(--warning-fg);
      outline-offset: 1px;
    }
    .title {
      font-size: var(--text-lg);
      overflow-wrap: anywhere;
    }
    .banner {
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
      background: var(--muted);
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .banner--warning {
      background: var(--warning-bg);
      color: var(--warning-fg);
    }
    .flag {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4);
      border: var(--border-width) solid color-mix(in oklch, var(--warning-fg) 40%, transparent);
      border-inline-start-width: calc(var(--border-width) * 4);
      border-radius: var(--control-radius);
      background: var(--warning-bg);
      color: var(--warning-fg);
    }
    .flag p {
      margin: 0;
    }
    .flag-title {
      font-size: var(--text-sm);
    }
    .flag-reason {
      overflow-wrap: anywhere;
    }
    .flag-date {
      font-size: var(--text-xs);
      opacity: 0.85;
    }
    .banner--danger {
      background: var(--danger-bg);
      color: var(--danger-fg);
    }
    .text {
      display: block;
      min-inline-size: 0;
    }
    .meta {
      overflow-wrap: anywhere;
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
      border: var(--border-width) solid var(--border);
      border-radius: var(--pill-radius);
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
    .block {
      display: grid;
      gap: calc(var(--spacing) * 2);
      padding-block-start: calc(var(--spacing) * 3);
      border-block-start: var(--border-width) solid var(--border);
    }
    .block h4 {
      font-size: var(--text-sm);
      color: var(--muted-foreground);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .block-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: calc(var(--spacing) * 2);
    }
    ul,
    ol {
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .sources,
    .relations,
    .history {
      display: grid;
      gap: calc(var(--spacing) * 2.5);
    }
    .source {
      display: grid;
      gap: calc(var(--spacing) * 1);
    }
    .source-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .source-ref {
      min-inline-size: 0;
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
      overflow-wrap: anywhere;
      white-space: pre-wrap;
    }
    .relations li {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 1.5);
    }
    .relation-kind {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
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
    .link-button.remove {
      color: var(--muted-foreground);
      font-size: var(--text-lg);
      line-height: 1;
    }
    .relation-form {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .chosen {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .history li {
      display: grid;
      gap: 0;
    }
    .history-title {
      font-weight: 600;
    }
    .history-note {
      overflow-wrap: anywhere;
    }
  `,
})
export class KnowledgeDetail {
  private readonly api = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly base = input.required<KnowledgeBase>();
  readonly rights = input.required<KnowledgeRights>();
  readonly entryId = input.required<string>();
  /** Reports the changed entry so the list can update. */
  readonly changed = output<KnowledgeEntryDetail>();
  readonly closed = output();
  readonly openEntry = output<string>();

  protected readonly t = t;
  protected readonly edgeLabel = edgeLabel;
  protected readonly confidentialityLabel = confidentialityLabel;
  protected readonly edgeKinds = KnowledgeEdgeKind.options;
  protected readonly entry = signal<KnowledgeEntryDetail | undefined>(undefined);
  protected readonly loadError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly actionError = signal<string | null>(null);
  protected readonly dialog = signal<"edit" | "reject" | "merge" | "board" | null>(null);
  protected readonly relating = signal(false);
  protected readonly relationKind = signal<KnowledgeEdgeKind>("justifies");
  protected readonly relationTarget = signal<KnowledgeEntry | null>(null);

  /** Project the entry belongs to, for links to chat, references and jobs. */
  protected readonly project = computed(() => {
    const base = this.base();
    return base.kind === "project" ? { workspaceId: base.workspaceId, projectId: base.projectId } : null;
  });

  protected readonly history = computed<readonly HistoryLine[]>(() =>
    [...(this.entry()?.history ?? [])]
      .sort((a, b) => b.at.localeCompare(a.at))
      .map((item) => ({
        id: item.id,
        title: t(`knowledge.actions.${item.action}`),
        meta: `${actorName(item.actor)} · ${formatDateTime(item.at, { dateStyle: "short", timeStyle: "short" })}`,
        note: item.note,
        before: item.action === "edited" ? snapshotFields(item.snapshot) : null,
      })),
  );

  constructor() {
    effect(() => {
      const id = this.entryId();
      const base = this.base();
      untracked(() => {
        this.load(base, id);
      });
    });
  }

  /** Reloads the open entry (the list calls this after a `knowledgeChanged` event). */
  reload(): void {
    this.load(this.base(), this.entryId());
  }

  private load(base: KnowledgeBase, id: string): void {
    const same = this.entry()?.id === id;
    if (!same) {
      this.entry.set(undefined);
      this.dialog.set(null);
      this.relating.set(false);
      this.actionError.set(null);
    }
    this.loadError.set(null);
    this.api
      .get(base, id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (detail) => {
          if (detail.id === this.entryId()) {
            this.entry.set(detail);
          }
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("knowledge.detail.loadFailed")));
        },
      });
  }

  protected kindLabel(entry: KnowledgeEntry): string {
    return kindLabel(entry.kind);
  }

  protected kindVariant(entry: KnowledgeEntry): PillVariant {
    return KIND_VARIANT[entry.kind];
  }

  protected statusLabel(entry: KnowledgeEntry): string {
    return statusLabel(entry.status);
  }

  protected statusVariant(entry: KnowledgeEntry): PillVariant {
    return STATUS_VARIANT[entry.status];
  }

  protected scope(entry: KnowledgeEntry): string | undefined {
    return scopeLabel(entry, this.base());
  }

  protected own(entry: KnowledgeEntry): boolean {
    return isOwnEntry(entry, this.base());
  }

  protected origin(entry: KnowledgeEntry): string {
    return entry.scope === "workspace" ? t("knowledge.detail.readOnlyWorkspace") : entry.scope === "instance" ? t("knowledge.detail.readOnlyInstance") : t("knowledge.detail.readOnlyProject");
  }

  protected createdBy(entry: KnowledgeEntry): string {
    return actorName(entry.createdBy);
  }

  protected date(iso: string): string {
    return formatDate(iso, { dateStyle: "medium" });
  }

  protected percent(confidence: number): number {
    return Math.round(confidence * 100);
  }

  protected validity(entry: KnowledgeEntry): string | null {
    if (entry.validFrom !== null && entry.validUntil !== null) {
      return t("knowledge.detail.validity", { from: this.date(entry.validFrom), until: this.date(entry.validUntil) });
    }
    if (entry.validFrom !== null) {
      return t("knowledge.detail.validFrom", { date: this.date(entry.validFrom) });
    }
    return entry.validUntil === null ? null : t("knowledge.detail.validUntil", { date: this.date(entry.validUntil) });
  }

  protected sourceKindLabel(source: KnowledgeSource): string {
    return sourceKindLabel(source.kind);
  }

  protected linkOf(source: KnowledgeSource): SourceLink | undefined {
    return sourceLink(source);
  }

  protected edgeText(edge: KnowledgeEdgeEnd, direction: "out" | "in"): string {
    return edgeLabel(edge.kind, direction);
  }

  protected edgeKind(edge: KnowledgeEdgeEnd): string {
    return kindLabel(edge.entryKind);
  }

  protected edgeVariant(edge: KnowledgeEdgeEnd): PillVariant {
    return KIND_VARIANT[edge.entryKind];
  }

  protected edgeKindOption(kind: KnowledgeEdgeKind): string {
    return edgeLabel(kind, "out");
  }

  protected canRelate(entry: KnowledgeEntryDetail): boolean {
    return this.base().kind === "project" && canEditEntry(entry, this.base(), this.rights());
  }

  /** The actions the person may use on this entry. */
  protected actions(entry: KnowledgeEntryDetail): { readonly approve: boolean; readonly edit: boolean; readonly reject: boolean; readonly merge: boolean; readonly outdated: boolean; readonly current: boolean; readonly promoteWorkspace: boolean; readonly promoteInstance: boolean } | null {
    const base = this.base();
    const rights = this.rights();
    const own = isOwnEntry(entry, base);
    const review = own && rights.canReview;
    const projectEntry = base.kind === "project" && own;
    const live = entry.status === "approved" || entry.status === "proposed";
    const shown = {
      approve: review && entry.status === "proposed",
      edit: canEditEntry(entry, base, rights) && entry.status !== "superseded" && entry.status !== "rejected",
      reject: review && entry.status === "proposed",
      merge: projectEntry && rights.canReview && live,
      outdated: review && entry.status === "approved",
      current: review && entry.status === "outdated",
      promoteWorkspace: projectEntry && rights.canPromoteWorkspace && entry.status === "approved" && entry.confidentiality === "normal",
      promoteInstance: projectEntry && rights.canPromoteInstance && entry.status === "approved" && entry.confidentiality === "normal",
    };
    return Object.values(shown).some(Boolean) ? shown : null;
  }

  protected updated(detail: KnowledgeEntryDetail): void {
    this.dialog.set(null);
    this.entry.set(detail);
    this.changed.emit(detail);
  }

  private run(request: Observable<KnowledgeEntryDetail>): void {
    this.busy.set(true);
    this.actionError.set(null);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (detail) => {
        this.busy.set(false);
        this.updated(detail);
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.actionError.set(apiErrorMessage(error, t("knowledge.detail.actionFailed")));
      },
    });
  }

  protected approve(entry: KnowledgeEntry): void {
    this.run(this.api.approve(this.base(), entry.id));
  }

  /** Whether the person may review (approve, mark outdated) this entry in its base. */
  protected canReviewEntry(entry: KnowledgeEntry): boolean {
    return isOwnEntry(entry, this.base()) && this.rights().canReview && entry.status === "approved";
  }

  protected canEdit(entry: KnowledgeEntry): boolean {
    return canEditEntry(entry, this.base(), this.rights());
  }

  /**
   * "Still valid": the server clears a flag only when an entry is edited or its status changes, and approving an approved entry
   * changes nothing, so the entry goes to "outdated" and straight back to "approved".
   */
  protected dismissFlag(entry: KnowledgeEntry): void {
    this.run(this.api.update(this.base(), entry.id, { status: "outdated" }).pipe(switchMap(() => this.api.update(this.base(), entry.id, { status: "approved" }))));
  }

  /** The source a `document` source of an entry points to (its reference is `sourceId:externalId`). */
  protected documentSourceId(source: KnowledgeSource): string | null {
    return source.kind === "document" ? (/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):/i.exec(source.ref)?.[1] ?? null) : null;
  }

  protected setStatus(entry: KnowledgeEntry, status: "outdated" | "approved"): void {
    this.run(this.api.update(this.base(), entry.id, { status }));
  }

  protected promote(entry: KnowledgeEntry, to: "workspace" | "instance"): void {
    this.run(this.api.promote(this.base(), entry.id, to));
  }

  protected removeEdge(entry: KnowledgeEntry, edge: KnowledgeEdgeEnd): void {
    this.run(this.api.removeEdge(this.base(), entry.id, edge.edgeId));
  }

  protected setRelationKind(event: Event): void {
    const target = event.target;
    const parsed = KnowledgeEdgeKind.safeParse(target instanceof HTMLSelectElement ? target.value : "");
    if (parsed.success) {
      this.relationKind.set(parsed.data);
    }
  }

  protected addEdge(entry: KnowledgeEntry): void {
    const target = this.relationTarget();
    if (target === null) {
      return;
    }
    this.run(this.api.addEdge(this.base(), entry.id, target.id, this.relationKind()));
    this.stopRelating();
  }

  protected stopRelating(): void {
    this.relating.set(false);
    this.relationTarget.set(null);
  }
}
