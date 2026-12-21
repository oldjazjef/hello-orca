import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { KNOWLEDGE_STARTER_MAX, type KnowledgeStarterSuggestion } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { Pill } from "../ui/pill";
import { KnowledgeApi } from "./knowledge-api";
import { KIND_VARIANT, kindLabel } from "./knowledge-labels";

/**
 * "Start with knowledge from similar projects": rules and decisions of the workspace and of sharing projects, best fit
 * first. The chosen ones are copied into the project as approved entries. Shown after creating a project (`closeOnEmpty`
 * closes it silently when there is nothing to suggest) and from the empty knowledge tab.
 */
@Component({
  selector: "orca-knowledge-starter-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, Pill],
  template: `
    @if (visible()) {
      <orca-dialog [heading]="t('knowledge.starter.heading')" [wide]="true" (closed)="closed.emit()">
        <div class="body" data-testid="knowledge-starter">
          <p class="hint">{{ t("knowledge.starter.description") }}</p>
          @if (error(); as message) {
            <p class="field-error" role="alert" data-testid="starter-error">{{ message }}</p>
          }
          @if (suggestions(); as list) {
            @if (list.length === 0) {
              <p class="hint card card--dashed" data-testid="starter-empty">{{ t("knowledge.starter.empty") }}</p>
            } @else {
              <div class="bar">
                <button type="button" class="btn btn-sm btn-ghost" (click)="toggleAll()" data-testid="starter-all">{{ t("knowledge.starter.selectAll") }}</button>
                <span class="hint" data-testid="starter-count">{{ t("knowledge.starter.selected", { count: chosen().size }) }}</span>
              </div>
              <ul class="list">
                @for (item of list; track item.entryId) {
                  <li>
                    <label class="item" [class.item--on]="chosen().has(item.entryId)">
                      <input type="checkbox" [checked]="chosen().has(item.entryId)" (change)="toggle(item.entryId)" data-testid="starter-check" />
                      <span class="item-text">
                        <span class="item-head">
                          <orca-pill [variant]="variant(item)">{{ kindLabel(item.kind) }}</orca-pill>
                          <strong class="item-title">{{ item.title }}</strong>
                        </span>
                        <span class="excerpt">{{ excerpt(item) }}</span>
                        <span class="hint">{{ t("knowledge.starter.origin", { origin: item.origin }) }}</span>
                      </span>
                    </label>
                  </li>
                }
              </ul>
            }
          } @else if (error() === null) {
            <p class="hint" role="status">{{ t("knowledge.starter.loading") }}</p>
          }
          <div class="inline-actions actions">
            <button type="button" (click)="closed.emit()" data-testid="starter-skip">{{ suggestions()?.length === 0 ? t("knowledge.starter.close") : t("knowledge.starter.skip") }}</button>
            @if ((suggestions()?.length ?? 0) > 0) {
              <button type="button" class="btn btn-primary" [disabled]="chosen().size === 0 || saving()" (click)="add()" data-testid="starter-add">
                {{ saving() ? t("knowledge.starter.adding") : t("knowledge.starter.add") }}
              </button>
            }
          </div>
        </div>
      </orca-dialog>
    }
  `,
  styles: `
    .body {
      display: grid;
      gap: calc(var(--spacing) * 3);
    }
    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: calc(var(--spacing) * 3);
    }
    .list {
      display: grid;
      gap: calc(var(--spacing) * 2);
      max-block-size: 22rem;
      margin: 0;
      padding: 0;
      overflow-y: auto;
      list-style: none;
    }
    .item {
      display: flex;
      gap: calc(var(--spacing) * 3);
      align-items: flex-start;
      padding: calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      cursor: pointer;
    }
    .item--on {
      border-color: var(--primary);
    }
    .item input {
      margin-block-start: calc(var(--spacing) * 1);
    }
    .item-text {
      display: grid;
      gap: calc(var(--spacing) * 1);
      min-inline-size: 0;
    }
    .item-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .item-title {
      overflow-wrap: anywhere;
    }
    .excerpt {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
      overflow-wrap: anywhere;
    }
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class KnowledgeStarterDialog implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  /** Close without showing anything when there are no suggestions (used right after creating a project). */
  readonly closeOnEmpty = input(false);
  readonly closed = output();
  /** How many entries were added. */
  readonly added = output<number>();

  protected readonly t = t;
  protected readonly kindLabel = kindLabel;
  protected readonly suggestions = signal<readonly KnowledgeStarterSuggestion[] | undefined>(undefined);
  protected readonly chosen = signal<ReadonlySet<string>>(new Set());
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly visible = computed(() => !(this.closeOnEmpty() && this.suggestions()?.length === 0 && this.error() === null));

  ngOnInit(): void {
    this.api
      .starterSuggestions(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.suggestions.set(response.suggestions);
          // The best fits are preselected; the person only removes what they do not want.
          this.chosen.set(new Set(response.suggestions.slice(0, Math.min(KNOWLEDGE_STARTER_MAX, 5)).map((item) => item.entryId)));
          if (this.closeOnEmpty() && response.suggestions.length === 0) {
            this.closed.emit();
          }
        },
        error: (error: unknown) => {
          if (this.closeOnEmpty()) {
            this.closed.emit();
            return;
          }
          this.error.set(apiErrorMessage(error, t("knowledge.starter.loadFailed")));
        },
      });
  }

  protected variant(item: KnowledgeStarterSuggestion): (typeof KIND_VARIANT)[KnowledgeStarterSuggestion["kind"]] {
    return KIND_VARIANT[item.kind];
  }

  protected excerpt(item: KnowledgeStarterSuggestion): string {
    return item.body.replace(/[#>*_`|-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
  }

  protected toggle(id: string): void {
    this.chosen.update((current) => {
      const next = new Set(current);
      if (!next.delete(id)) {
        next.add(id);
      }
      return next;
    });
  }

  protected toggleAll(): void {
    const list = this.suggestions() ?? [];
    const all = list.slice(0, KNOWLEDGE_STARTER_MAX).map((item) => item.entryId);
    this.chosen.update((current) => (current.size === all.length ? new Set() : new Set(all)));
  }

  protected add(): void {
    const ids = [...this.chosen()];
    if (ids.length === 0 || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    this.api
      .starter(this.workspaceId(), this.projectId(), ids)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.saving.set(false);
          this.added.emit(response.created);
          this.closed.emit();
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.starter.failed")));
        },
      });
  }
}
