import { HttpClient } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { EMBEDDING_MODEL_MAX, EmbeddingSettings } from "@orca/protocol";
import { map } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";

const URL = "/api/admin/knowledge/embeddings";

/** Admin: whether the database can do vector search, and which model provider embeds the knowledge. */
@Component({
  selector: "orca-embeddings-card",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="card body" data-testid="embeddings-card">
      <p class="hint">{{ t("external.embeddings.description") }}</p>
      @if (settings(); as current) {
        <p [class.off]="current.vector === 'unavailable'" data-testid="embeddings-vector">{{ vectorText(current.vector) }}</p>
        @if (current.vector !== "unavailable") {
          <form (submit)="$event.preventDefault(); save()">
            <label>
              {{ t("external.embeddings.provider") }}
              <select (change)="setProvider($event)" data-testid="embeddings-provider">
                <option value="" [selected]="providerId() === ''">{{ t("external.embeddings.off") }}</option>
                @for (provider of current.providers; track provider.id) {
                  <option [value]="provider.id" [selected]="providerId() === provider.id">{{ provider.name }} ({{ provider.workspaceName }}) – {{ provider.baseUrl }}</option>
                }
              </select>
            </label>
            <label>
              {{ t("external.embeddings.model") }}
              <input type="text" [value]="model()" [attr.maxlength]="modelMax" [disabled]="providerId() === ''" [attr.placeholder]="t('external.embeddings.modelPlaceholder')" (input)="setModel($event)" autocomplete="off" spellcheck="false" data-testid="embeddings-model" />
            </label>
            @if (current.providers.length === 0) {
              <p class="hint">{{ t("external.embeddings.noProviders") }}</p>
            }
            <div class="inline-actions">
              <button type="submit" class="btn btn-primary btn-sm" [disabled]="busy() || (providerId() !== '' && model().trim() === '')" data-testid="embeddings-save">{{ busy() ? t("external.embeddings.saving") : t("external.embeddings.save") }}</button>
              @if (saved()) {
                <span class="hint" role="status">{{ t("external.embeddings.saved") }}</span>
              }
              @if (current.providerId !== null) {
                <span class="hint" data-testid="embeddings-progress">{{ t("external.embeddings.progress", { indexed: current.indexed, total: current.total }) }}</span>
              }
            </div>
          </form>
          @if (current.lastError; as message) {
            <p class="field-error">{{ t("external.embeddings.lastError", { message }) }}</p>
          }
        }
      } @else if (error() === null) {
        <p role="status" class="muted">{{ t("external.embeddings.loading") }}</p>
      }
      @if (error(); as message) {
        <p class="field-error" role="alert" data-testid="embeddings-error">{{ message }}</p>
      }
    </div>
  `,
  styles: `
    .body,
    form {
      display: grid;
      gap: calc(var(--spacing) * 3);
    }
    p {
      margin: 0;
    }
    .off {
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
      background: var(--muted);
      color: var(--muted-foreground);
    }
  `,
})
export class EmbeddingsCard implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly t = t;
  protected readonly modelMax = EMBEDDING_MODEL_MAX;
  protected readonly settings = signal<EmbeddingSettings | undefined>(undefined);
  protected readonly providerId = signal("");
  protected readonly model = signal("");
  protected readonly busy = signal(false);
  protected readonly saved = signal(false);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    this.http
      .get<unknown>(URL)
      .pipe(
        map((body) => EmbeddingSettings.parse(body)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (settings) => {
          this.apply(settings);
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("external.embeddings.loadFailed")));
        },
      });
  }

  protected vectorText(vector: EmbeddingSettings["vector"]): string {
    return t(`external.embeddings.${vector}`);
  }

  private apply(settings: EmbeddingSettings): void {
    this.settings.set(settings);
    this.providerId.set(settings.providerId ?? "");
    this.model.set(settings.model);
  }

  protected setProvider(event: Event): void {
    const target = event.target;
    this.providerId.set(target instanceof HTMLSelectElement ? target.value : "");
    this.saved.set(false);
  }

  protected setModel(event: Event): void {
    const target = event.target;
    this.model.set(target instanceof HTMLInputElement ? target.value : "");
    this.saved.set(false);
  }

  protected save(): void {
    const providerId = this.providerId();
    this.busy.set(true);
    this.saved.set(false);
    this.error.set(null);
    this.http
      .put<unknown>(URL, { providerId: providerId === "" ? null : providerId, model: providerId === "" ? "" : this.model().trim() })
      .pipe(
        map((body) => EmbeddingSettings.parse(body)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (settings) => {
          this.busy.set(false);
          this.saved.set(true);
          this.apply(settings);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("external.embeddings.saveFailed")));
        },
      });
  }
}
