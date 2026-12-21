import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { KNOWLEDGE_TITLE_MAX, KnowledgeKind } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { Toasts } from "../ui/toasts";
import { KnowledgeApi } from "./knowledge-api";
import { kindLabel } from "./knowledge-labels";

/** The first non-empty line of a message without Markdown marks, shortened: the suggested title. */
export function titleFromMessage(body: string): string {
  const line = body
    .split("\n")
    .map((text) => text.replace(/^[\s#>*\-•]+/, "").replace(/[*_`]/g, "").trim())
    .find((text) => text !== "");
  if (line === undefined) {
    return "";
  }
  return line.length <= 120 ? line : `${line.slice(0, 119).trimEnd()}…`;
}

/** Saves a chat message as a knowledge entry (kind, title); the message is the text and the source. */
@Component({
  selector: "orca-save-knowledge-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog],
  template: `
    <orca-dialog [heading]="t('knowledge.save.heading')" (closed)="closed.emit()">
      <form class="form" (submit)="$event.preventDefault(); submit()" novalidate data-testid="save-knowledge-form">
        <p class="hint">{{ t("knowledge.save.description") }}</p>
        <blockquote class="preview" [attr.aria-label]="t('knowledge.save.preview')">{{ body() }}</blockquote>
        <div class="field">
          <label for="save-knowledge-kind">{{ t("knowledge.save.kind") }}</label>
          <select id="save-knowledge-kind" (change)="setKind($event)" data-testid="save-knowledge-kind">
            @for (option of kinds; track option) {
              <option [value]="option" [selected]="option === kind()">{{ kindLabel(option) }}</option>
            }
          </select>
        </div>
        <div class="field">
          <label for="save-knowledge-title">{{ t("knowledge.save.title") }}</label>
          <input id="save-knowledge-title" [value]="title()" (input)="onTitle($event)" [attr.maxlength]="titleMax" autocomplete="off" data-testid="save-knowledge-title" />
          @if (missing()) {
            <p class="field-error" role="alert">{{ t("knowledge.save.titleRequired") }}</p>
          }
        </div>
        @if (error(); as message) {
          <p class="field-error" role="alert" data-testid="save-knowledge-error">{{ message }}</p>
        }
        <div class="inline-actions actions">
          <button type="button" (click)="closed.emit()">{{ t("knowledge.save.cancel") }}</button>
          <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="save-knowledge-confirm">{{ t("knowledge.save.confirm") }}</button>
        </div>
      </form>
    </orca-dialog>
  `,
  styles: `
    .field {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .preview {
      margin: 0;
      max-block-size: 8rem;
      overflow-y: auto;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-inline-start: calc(var(--border-width) * 3) solid var(--border);
      color: var(--muted-foreground);
      font-size: var(--text-sm);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class SaveKnowledgeDialog implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly toasts = inject(Toasts);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly messageId = input.required<string>();
  readonly body = input.required<string>();
  readonly closed = output();

  protected readonly t = t;
  protected readonly kindLabel = kindLabel;
  protected readonly kinds = KnowledgeKind.options;
  protected readonly titleMax = KNOWLEDGE_TITLE_MAX;
  protected readonly kind = signal<KnowledgeKind>("fact");
  protected readonly title = signal("");
  protected readonly missing = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    this.title.set(titleFromMessage(this.body()));
  }

  protected setKind(event: Event): void {
    const target = event.target;
    const parsed = KnowledgeKind.safeParse(target instanceof HTMLSelectElement ? target.value : "");
    if (parsed.success) {
      this.kind.set(parsed.data);
    }
  }

  protected onTitle(event: Event): void {
    const target = event.target;
    this.title.set(target instanceof HTMLInputElement ? target.value : "");
  }

  protected submit(): void {
    const title = this.title().trim();
    this.missing.set(title === "");
    if (title === "" || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    this.api
      .fromMessage(this.workspaceId(), this.projectId(), { messageId: this.messageId(), kind: this.kind(), title })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (entry) => {
          this.saving.set(false);
          this.toasts.show(entry.status === "proposed" ? t("knowledge.save.savedProposed") : t("knowledge.save.savedApproved"), {
            label: t("knowledge.save.openEntry"),
            commands: ["/w", this.workspaceId(), "p", this.projectId()],
            queryParams: { tab: "knowledge", entry: entry.id },
          });
          this.closed.emit();
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.save.failed")));
        },
      });
  }
}
