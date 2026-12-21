import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { KNOWLEDGE_REASON_MAX, type KnowledgeEntryDetail } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { type KnowledgeBase, KnowledgeApi } from "./knowledge-api";

/** Asks for the reason and rejects an entry; the reason goes into the history. */
@Component({
  selector: "orca-knowledge-reject-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog],
  template: `
    <orca-dialog [heading]="t('knowledge.reject.heading')" (closed)="closed.emit()">
      <form class="form" (submit)="$event.preventDefault(); submit()" novalidate data-testid="knowledge-reject-form">
        <p class="entry-title">{{ title() }}</p>
        <div class="field">
          <label for="knowledge-reject-reason">{{ t("knowledge.reject.reason") }}</label>
          <textarea id="knowledge-reject-reason" rows="3" [value]="reason()" (input)="onInput($event)" [attr.maxlength]="reasonMax" data-testid="knowledge-reject-reason"></textarea>
          <p class="hint">{{ t("knowledge.reject.reasonHint") }}</p>
          @if (missing()) {
            <p class="field-error" role="alert">{{ t("knowledge.reject.reasonRequired") }}</p>
          }
        </div>
        @if (error(); as message) {
          <p class="field-error" role="alert">{{ message }}</p>
        }
        <div class="inline-actions actions">
          <button type="button" (click)="closed.emit()">{{ t("knowledge.reject.cancel") }}</button>
          <button type="submit" class="btn btn-destructive" [disabled]="saving()" data-testid="knowledge-reject-confirm">{{ t("knowledge.reject.confirm") }}</button>
        </div>
      </form>
    </orca-dialog>
  `,
  styles: `
    .field {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .entry-title {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class KnowledgeRejectDialog {
  private readonly api = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly base = input.required<KnowledgeBase>();
  readonly entryId = input.required<string>();
  readonly title = input.required<string>();
  readonly rejected = output<KnowledgeEntryDetail>();
  readonly closed = output();

  protected readonly t = t;
  protected readonly reasonMax = KNOWLEDGE_REASON_MAX;
  protected readonly reason = signal("");
  protected readonly missing = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected onInput(event: Event): void {
    const target = event.target;
    this.reason.set(target instanceof HTMLTextAreaElement ? target.value : "");
  }

  protected submit(): void {
    const reason = this.reason().trim();
    this.missing.set(reason === "");
    if (reason === "" || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    this.api
      .reject(this.base(), this.entryId(), reason)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (detail) => {
          this.saving.set(false);
          this.rejected.emit(detail);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.detail.actionFailed")));
        },
      });
  }
}
