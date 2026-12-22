import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideChevronDown, lucideChevronRight } from "@ng-icons/lucide";
import type { KnowledgeHint, KnowledgeHintChoice, KnowledgeHintEntry } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { KnowledgeApi } from "../knowledge/knowledge-api";
import { KIND_VARIANT, kindLabel } from "../knowledge/knowledge-labels";
import { Pill } from "../ui/pill";
import { ChatStore } from "./chat-store";

/** Where an entry opens: the project's own knowledge tab, or the workspace / instance knowledge page. */
export interface HintLink {
  readonly commands: readonly string[];
  readonly queryParams: Readonly<Record<string, string | null>>;
}

export function hintEntryLink(entry: KnowledgeHintEntry, workspaceId: string, projectId: string): HintLink {
  if (entry.scope === "project" && entry.projectId === projectId) {
    return { commands: ["/w", workspaceId, "p", projectId], queryParams: { tab: "knowledge", view: null, entry: entry.entryId } };
  }
  return { commands: ["/w", workspaceId, "knowledge"], queryParams: { scope: entry.scope === "instance" ? "instance" : null, entry: entry.entryId } };
}

/**
 * The "Related knowledge" card the server posts under a request, a plan or a job start. `hints` and `auto` only inform;
 * `ask` offers "Yes, apply" (creates decisions in this project), "No" and "Never for this project" while it is pending.
 * The entries are collapsed until someone opens them; an open question and its buttons stay visible.
 */
@Component({
  selector: "orca-knowledge-hint-card",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgIcon, Pill, RouterLink],
  providers: [provideIcons({ lucideChevronDown, lucideChevronRight })],
  template: `
    @let h = current();
    <section class="hint-card" [attr.data-status]="h.status" [attr.data-mode]="h.mode" [attr.aria-label]="t('knowledge.hint.ariaLabel')" data-testid="knowledge-hint">
      <button type="button" class="toggle" [attr.aria-expanded]="expanded()" (click)="expanded.set(!expanded())" data-testid="hint-toggle">
        <ng-icon [name]="expanded() ? 'lucideChevronDown' : 'lucideChevronRight'" size="16" aria-hidden="true" />
        <strong>{{ heading() }}</strong>
        <span class="count">{{ h.entries.length }}</span>
      </button>
      @if (expanded() || h.status === "pending") {
        <p class="lead">{{ lead() }}</p>
      }
      @if (expanded()) {
        <ul class="entries" data-testid="hint-entries">
          @for (entry of h.entries; track entry.entryId) {
            <li class="entry" data-testid="hint-entry">
              <span class="entry-head">
                <orca-pill [variant]="variant(entry)">{{ kindLabel(entry.kind) }}</orca-pill>
                <a class="entry-title" [routerLink]="link(entry).commands" [queryParams]="link(entry).queryParams" queryParamsHandling="merge" [attr.title]="t('knowledge.hint.open')">{{ entry.title }}</a>
                <span class="hint origin">{{ t("knowledge.hint.from", { origin: entry.origin }) }}</span>
              </span>
              @if (entry.snippet !== "") {
                <span class="snippet">{{ entry.snippet }}</span>
              }
            </li>
          }
        </ul>
      }
      @if (h.status === "pending") {
        <div class="actions">
          <button type="button" class="btn btn-sm btn-primary" [disabled]="busy()" (click)="answer('yes')" data-testid="hint-yes">{{ t("knowledge.hint.yes") }}</button>
          <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="answer('no')" data-testid="hint-no">{{ t("knowledge.hint.no") }}</button>
          <button type="button" class="btn btn-sm btn-ghost" [disabled]="busy()" (click)="answer('never')" data-testid="hint-never">{{ t("knowledge.hint.never") }}</button>
        </div>
      } @else if (outcome(); as text) {
        <p class="outcome" data-testid="hint-outcome">{{ text }}</p>
      }
      @if (error(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      inline-size: 100%;
      max-inline-size: 42rem;
    }
    .hint-card {
      display: grid;
      gap: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-inline-start: 3px solid var(--primary);
      border-radius: var(--card-radius);
      background: var(--card);
      color: var(--card-foreground);
      font-size: var(--text-sm);
      font-style: normal;
    }
    .hint-card[data-status="pending"] {
      border-inline-start-color: var(--warning-fg);
    }
    .toggle {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .toggle:hover strong {
      text-decoration: underline;
    }
    .count {
      color: var(--muted-foreground);
    }
    .lead {
      margin: 0;
      color: var(--muted-foreground);
    }
    .entries {
      display: grid;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .entry {
      display: grid;
      gap: calc(var(--spacing) * 0.5);
    }
    .entry-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .entry-title {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .snippet {
      color: var(--muted-foreground);
      overflow-wrap: anywhere;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
    .outcome {
      margin: 0;
      font-weight: 600;
    }
  `,
})
export class KnowledgeHintCard {
  private readonly api = inject(KnowledgeApi);
  private readonly store = inject(ChatStore);
  private readonly destroyRef = inject(DestroyRef);

  readonly hint = input.required<KnowledgeHint>();

  protected readonly t = t;
  protected readonly kindLabel = kindLabel;
  /** The answered state, kept locally so the card changes at once (the server's answer replaces the input). */
  private readonly answered = signal<KnowledgeHint | null>(null);
  protected readonly current = computed(() => {
    const local = this.answered();
    const input = this.hint();
    return local !== null && local.id === input.id && input.status === "pending" ? local : input;
  });
  protected readonly expanded = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly heading = computed(() => {
    switch (this.current().stage) {
      case "request":
        return t("knowledge.hint.request");
      case "plan":
        return t("knowledge.hint.plan");
      case "job":
        return t("knowledge.hint.job");
    }
  });

  protected readonly lead = computed(() => {
    switch (this.current().mode) {
      case "hints":
        return t("knowledge.hint.hintsLead");
      case "ask":
        return t("knowledge.hint.askLead");
      case "auto":
        return t("knowledge.hint.autoLead");
    }
  });

  /** What happened to an `ask` card; informational cards have no outcome. */
  protected readonly outcome = computed<string | null>(() => {
    const h = this.current();
    switch (h.status) {
      case "applied":
        return h.answeredBy === null ? t("knowledge.hint.appliedAnonymous", { count: h.appliedEntryIds.length }) : t("knowledge.hint.applied", { name: h.answeredBy, count: h.appliedEntryIds.length });
      case "declined":
        return t("knowledge.hint.declined");
      case "never":
        return t("knowledge.hint.never_done");
      default:
        return null;
    }
  });

  protected variant(entry: KnowledgeHintEntry): (typeof KIND_VARIANT)[KnowledgeHintEntry["kind"]] {
    return KIND_VARIANT[entry.kind];
  }

  protected link(entry: KnowledgeHintEntry): HintLink {
    const { workspaceId, projectId } = this.store.projectScope;
    return hintEntryLink(entry, workspaceId, projectId);
  }

  protected answer(choice: KnowledgeHintChoice): void {
    if (this.busy()) {
      return;
    }
    const { workspaceId, projectId } = this.store.projectScope;
    this.busy.set(true);
    this.error.set(null);
    this.api
      .answerHint(workspaceId, projectId, this.hint().id, { choice })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (hint) => {
          this.busy.set(false);
          this.answered.set(hint);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.hint.failed")));
        },
      });
  }
}
