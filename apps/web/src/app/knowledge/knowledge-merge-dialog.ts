import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { KnowledgeEntry, KnowledgeEntryDetail } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { type KnowledgeBase, KnowledgeApi } from "./knowledge-api";
import { KnowledgePicker } from "./knowledge-picker";

/** Chooses the entry a duplicate is merged into; sources and relations move there. */
@Component({
  selector: "orca-knowledge-merge-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, KnowledgePicker],
  template: `
    <orca-dialog [heading]="t('knowledge.merge.heading')" [wide]="true" (closed)="closed.emit()">
      <div class="form" data-testid="knowledge-merge-dialog">
        <p class="hint">{{ t("knowledge.merge.description", { title: title() }) }}</p>
        <orca-knowledge-picker [base]="base()" [label]="t('knowledge.merge.search')" [exclude]="[entryId()]" [selectedId]="target()?.id ?? null" (picked)="target.set($event)" />
        @if (target(); as chosen) {
          <p class="chosen" data-testid="knowledge-merge-target">{{ t("knowledge.merge.chosen", { title: chosen.title }) }}</p>
        }
        @if (error(); as message) {
          <p class="field-error" role="alert">{{ message }}</p>
        }
        <div class="inline-actions actions">
          <button type="button" (click)="closed.emit()">{{ t("knowledge.merge.cancel") }}</button>
          <button type="button" class="btn btn-primary" [disabled]="saving() || target() === null" (click)="submit()" data-testid="knowledge-merge-confirm">{{ t("knowledge.merge.confirm") }}</button>
        </div>
      </div>
    </orca-dialog>
  `,
  styles: `
    .chosen {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class KnowledgeMergeDialog {
  private readonly api = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly base = input.required<KnowledgeBase>();
  readonly entryId = input.required<string>();
  readonly title = input.required<string>();
  /** The entry that was merged; the target is in its `supersededBy`. */
  readonly merged = output<KnowledgeEntryDetail>();
  readonly closed = output();

  protected readonly t = t;
  protected readonly target = signal<KnowledgeEntry | null>(null);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected submit(): void {
    const target = this.target();
    if (target === null || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    this.api
      .merge(this.base(), this.entryId(), target.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (detail) => {
          this.saving.set(false);
          this.merged.emit(detail);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.detail.actionFailed")));
        },
      });
  }
}
