import { ChangeDetectionStrategy, Component, input, output } from "@angular/core";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideBookmark, lucideFile, lucideLayoutDashboard, lucideWorkflow } from "@ng-icons/lucide";
import type { ContextMentionCandidate, ContextMentionKind, MentionCandidate } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { Avatar } from "../ui/avatar";
import { Pill, type PillVariant } from "../ui/pill";
import { JOB_STATUS_LABELS } from "./job-labels";
import { type Suggestion, suggestionKey, suggestionToken } from "./mention-autocomplete";

const CONTEXT_LABEL_KEYS = { ref: "chat.composer.context.ref", board: "chat.composer.context.board", file: "chat.composer.context.file", job: "chat.composer.context.job" } as const;
const CONTEXT_HINT_KEYS = { ref: "chat.composer.context.refHint", board: "chat.composer.context.boardHint", file: "chat.composer.context.fileHint", job: "chat.composer.context.jobHint" } as const;
const CONTEXT_ICONS: Record<ContextMentionKind, string> = { ref: "lucideBookmark", board: "lucideLayoutDashboard", file: "lucideFile", job: "lucideWorkflow" };
const CONTEXT_VARIANTS: Record<ContextMentionKind, PillVariant> = { ref: "purple", board: "warning", file: "success", job: "info" };

/**
 * The suggestion list for an open `@…`: people, teams and agents, the categories (`@ref:` …) and references, boards, files
 * and jobs. Only shows the list; the text field it belongs to (chat composer, `MentionField`) handles the keys.
 */
@Component({
  selector: "orca-mention-list",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Pill, NgIcon],
  providers: [provideIcons({ lucideBookmark, lucideFile, lucideLayoutDashboard, lucideWorkflow })],
  template: `
    <ul role="listbox" [attr.aria-label]="t('chat.composer.mentionSuggestions')" data-testid="mention-suggestions">
      @for (item of suggestions(); track suggestionKey(item); let index = $index) {
        <li
          role="option"
          [attr.aria-selected]="index === activeIndex()"
          [class.active]="index === activeIndex()"
          [attr.data-handle]="token(item)"
          [attr.data-type]="item.type"
          (mousedown)="$event.preventDefault(); chosen.emit(item)"
        >
          @switch (item.type) {
            @case ("mention") {
              <orca-avatar [name]="item.candidate.label" size="sm" />
              <strong>&#64;{{ item.candidate.handle }}</strong>
              <orca-pill [variant]="kindVariant(item.candidate)" [attr.data-kind]="item.candidate.kind" data-testid="mention-kind">{{ kindLabel(item.candidate) }}</orca-pill>
              <span class="label">{{ item.candidate.label }}</span>
              @if (item.candidate.detail !== null) {
                <small class="detail">{{ item.candidate.detail }}</small>
              }
            }
            @case ("category") {
              <span class="context-icon" aria-hidden="true"><ng-icon [name]="icons[item.kind]" size="1rem" /></span>
              <strong>&#64;{{ item.kind }}:</strong>
              <span class="label">{{ t(hintKeys[item.kind]) }}</span>
              <small class="detail">{{ categoryCount(item.kind) }}</small>
            }
            @case ("context") {
              <span class="context-icon" aria-hidden="true"><ng-icon [name]="icons[item.candidate.kind]" size="1rem" /></span>
              <strong>&#64;{{ token(item) }}</strong>
              <orca-pill [variant]="variants[item.candidate.kind]" [attr.data-kind]="item.candidate.kind" data-testid="mention-kind">{{ t(labelKeys[item.candidate.kind]) }}</orca-pill>
              @if (item.candidate.kind !== "file") {
                <span class="label">{{ item.candidate.label }}</span>
              }
              @if (contextDetail(item.candidate); as detail) {
                <small class="detail">{{ detail }}</small>
              }
            }
          }
        </li>
      }
    </ul>
  `,
  styles: `
    :host {
      display: block;
    }
    ul {
      margin: 0;
      padding: calc(var(--spacing) * 1.5);
      list-style: none;
      background: var(--popover);
      color: var(--popover-foreground);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      box-shadow: var(--shadow-lg);
      max-block-size: 16rem;
      overflow-y: auto;
      font-size: var(--text-base);
      font-weight: 400;
    }
    li {
      display: flex;
      gap: calc(var(--spacing) * 2);
      align-items: center;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2);
      border-radius: var(--control-radius);
      cursor: pointer;
    }
    li.active,
    li:hover {
      background: var(--accent);
      color: var(--accent-foreground);
    }
    strong {
      overflow-wrap: anywhere;
    }
    .label {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .detail {
      margin-inline-start: auto;
    }
    .context-icon {
      display: inline-grid;
      place-items: center;
      inline-size: 1.5rem;
      block-size: 1.5rem;
      border-radius: 999px;
      background: var(--muted);
      color: var(--muted-foreground);
      flex: none;
    }
  `,
})
export class MentionList {
  protected readonly t = t;
  readonly suggestions = input.required<readonly Suggestion[]>();
  readonly activeIndex = input(0);
  /** All context candidates of the field, for the number of entries behind a category. */
  readonly counts = input<readonly ContextMentionCandidate[]>([]);
  readonly chosen = output<Suggestion>();

  protected readonly suggestionKey = suggestionKey;
  protected readonly token = suggestionToken;
  protected readonly icons = CONTEXT_ICONS;
  protected readonly variants = CONTEXT_VARIANTS;
  protected readonly labelKeys = CONTEXT_LABEL_KEYS;
  protected readonly hintKeys = CONTEXT_HINT_KEYS;

  protected kindVariant(candidate: MentionCandidate): PillVariant {
    switch (candidate.kind) {
      case "agent":
        return "info";
      case "team":
        return "success";
      case "user":
        return "neutral";
    }
  }

  protected kindLabel(candidate: MentionCandidate): string {
    return t(`chat.composer.kind.${candidate.kind}`);
  }

  protected categoryCount(kind: ContextMentionKind): string {
    const count = this.counts().filter((candidate) => candidate.kind === kind).length;
    return t("chat.composer.context.count", { count });
  }

  /** Detail of a reference, board or job in the active language. */
  protected contextDetail(candidate: ContextMentionCandidate): string | null {
    switch (candidate.kind) {
      case "ref":
        return candidate.referenceKind === null ? null : t(`references.kinds.${candidate.referenceKind}`);
      case "board":
        return candidate.elementCount === null ? null : t("chat.composer.context.elements", { count: candidate.elementCount });
      case "file":
        return null;
      case "job":
        return [candidate.detail, candidate.jobStatus === null ? null : JOB_STATUS_LABELS[candidate.jobStatus]].filter((part) => part !== null).join(" · ");
    }
  }
}
