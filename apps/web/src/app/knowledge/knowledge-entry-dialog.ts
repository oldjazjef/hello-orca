import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  KNOWLEDGE_BODY_MAX,
  KNOWLEDGE_TITLE_MAX,
  KnowledgeConfidentiality,
  type KnowledgeEntry,
  type KnowledgeEntryDetail,
  KnowledgeKind,
  type UpdateKnowledgeEntryRequest,
} from "@orca/protocol";
import type { Observable } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { type KnowledgeBase, KnowledgeApi } from "./knowledge-api";
import { confidentialityLabel, kindLabel, parseTags } from "./knowledge-labels";

/** What the dialog does: a new entry, changes to an entry, or changes plus approval of a proposal. */
export type EntryDialogMode = "create" | "edit" | "approve";

/** Dialog for a knowledge entry: kind, title, Markdown text, tags and confidentiality. */
@Component({
  selector: "orca-knowledge-entry-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog],
  template: `
    <orca-dialog [heading]="heading()" [wide]="true" (closed)="closed.emit()">
      <form class="form" (submit)="$event.preventDefault(); submit()" novalidate data-testid="knowledge-entry-form">
        @if (mode() === "create" && proposeNote()) {
          <p class="hint">{{ t("knowledge.form.proposeNote") }}</p>
        }
        <div class="row">
          <div class="field">
            <label for="knowledge-kind">{{ t("knowledge.form.kind") }}</label>
            <select id="knowledge-kind" [value]="kind()" (change)="setKind($event)" data-testid="knowledge-form-kind">
              @for (option of kinds; track option) {
                <option [value]="option" [selected]="option === kind()">{{ kindLabel(option) }}</option>
              }
            </select>
          </div>
          <div class="field">
            <label for="knowledge-confidentiality">{{ t("knowledge.form.confidentiality") }}</label>
            <select id="knowledge-confidentiality" [value]="confidentiality()" (change)="setConfidentiality($event)" data-testid="knowledge-form-confidentiality">
              @for (option of confidentialities; track option) {
                <option [value]="option" [selected]="option === confidentiality()">{{ confidentialityLabel(option) }}</option>
              }
            </select>
          </div>
        </div>
        <p class="hint">{{ t("knowledge.form.confidentialityHint") }}</p>
        <div class="field">
          <label for="knowledge-title">{{ t("knowledge.form.title") }}</label>
          <input
            id="knowledge-title"
            [value]="title()"
            (input)="title.set(valueOf($event))"
            [attr.placeholder]="t('knowledge.form.titlePlaceholder')"
            [attr.maxlength]="titleMax"
            autocomplete="off"
            data-testid="knowledge-form-title"
          />
          @if (titleError()) {
            <p class="field-error" role="alert">{{ t("knowledge.form.titleRequired") }}</p>
          }
        </div>
        <div class="field">
          <label for="knowledge-body">{{ t("knowledge.form.body") }}</label>
          <textarea id="knowledge-body" rows="8" [value]="body()" (input)="body.set(valueOf($event))" [attr.maxlength]="bodyMax" data-testid="knowledge-form-body"></textarea>
          <p class="hint">{{ t("knowledge.form.bodyHint") }}</p>
        </div>
        <div class="field">
          <label for="knowledge-tags">{{ t("knowledge.form.tags") }}</label>
          <input id="knowledge-tags" [value]="tags()" (input)="tags.set(valueOf($event))" autocomplete="off" data-testid="knowledge-form-tags" />
          <p class="hint">{{ t("knowledge.form.tagsHint") }}</p>
        </div>
        @if (error(); as message) {
          <p class="field-error" role="alert" data-testid="knowledge-form-error">{{ message }}</p>
        }
        <div class="inline-actions actions">
          <button type="button" (click)="closed.emit()">{{ t("knowledge.form.cancel") }}</button>
          <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="knowledge-form-submit">{{ submitLabel() }}</button>
        </div>
      </form>
    </orca-dialog>
  `,
  styles: `
    .row {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
      gap: calc(var(--spacing) * 3);
    }
    .field {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class KnowledgeEntryDialog implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly base = input.required<KnowledgeBase>();
  readonly mode = input<EntryDialogMode>("create");
  /** The entry to change (edit and approve). */
  readonly entry = input<KnowledgeEntry | null>(null);
  /** The person may not review: a new entry becomes a proposal. */
  readonly proposeNote = input(false);
  readonly saved = output<KnowledgeEntryDetail>();
  readonly closed = output();

  protected readonly t = t;
  protected readonly kindLabel = kindLabel;
  protected readonly confidentialityLabel = confidentialityLabel;
  protected readonly kinds = KnowledgeKind.options;
  protected readonly confidentialities = KnowledgeConfidentiality.options;
  protected readonly titleMax = KNOWLEDGE_TITLE_MAX;
  protected readonly bodyMax = KNOWLEDGE_BODY_MAX;

  protected readonly kind = signal<KnowledgeKind>("rule");
  protected readonly confidentiality = signal<KnowledgeConfidentiality>("normal");
  protected readonly title = signal("");
  protected readonly body = signal("");
  protected readonly tags = signal("");
  protected readonly titleError = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    const entry = this.entry();
    if (entry !== null) {
      this.kind.set(entry.kind);
      this.confidentiality.set(entry.confidentiality);
      this.title.set(entry.title);
      this.body.set(entry.body);
      this.tags.set(entry.tags.join(", "));
    }
  }

  protected heading(): string {
    return this.mode() === "create" ? t("knowledge.form.newHeading") : this.mode() === "approve" ? t("knowledge.review.editHeading") : t("knowledge.form.editHeading");
  }

  protected submitLabel(): string {
    return this.mode() === "create" ? t("knowledge.form.create") : this.mode() === "approve" ? t("knowledge.review.approveWithEdit") : t("knowledge.form.save");
  }

  protected valueOf(event: Event): string {
    const target = event.target;
    return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target.value : "";
  }

  protected setKind(event: Event): void {
    const parsed = KnowledgeKind.safeParse(selectValue(event));
    if (parsed.success) {
      this.kind.set(parsed.data);
    }
  }

  protected setConfidentiality(event: Event): void {
    const parsed = KnowledgeConfidentiality.safeParse(selectValue(event));
    if (parsed.success) {
      this.confidentiality.set(parsed.data);
    }
  }

  protected submit(): void {
    const title = this.title().trim();
    this.titleError.set(title === "");
    if (title === "" || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    const fields = { kind: this.kind(), title, body: this.body(), tags: parseTags(this.tags()), confidentiality: this.confidentiality() };
    const entry = this.entry();
    let request: Observable<KnowledgeEntryDetail>;
    if (this.mode() === "create" || entry === null) {
      request = this.api.create(this.base(), fields);
    } else {
      const changes: UpdateKnowledgeEntryRequest = fields;
      request = this.mode() === "approve" ? this.api.approveWithEdit(this.base(), entry.id, changes) : this.api.update(this.base(), entry.id, changes);
    }
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (detail) => {
        this.saving.set(false);
        this.saved.emit(detail);
      },
      error: (error: unknown) => {
        this.saving.set(false);
        this.error.set(apiErrorMessage(error, t("knowledge.form.saveFailed")));
      },
    });
  }
}

function selectValue(event: Event): string {
  const target = event.target;
  return target instanceof HTMLSelectElement ? target.value : "";
}
