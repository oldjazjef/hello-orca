import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { DEFAULT_MERGE_METHOD, MergeSettings, type UpdateMergeSettingsRequestInput, UpdateMergeSettingsRequest } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";

/** Merge-Einstellungen eines Projekts (FR-MERGE-03/04): Reihenfolge, Methode, Mitglieder dürfen mergen. Nur Owner und Admins bearbeiten. */
@Component({
  selector: "orca-merge-settings",
  imports: [ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="merge-settings" aria-labelledby="merge-settings-heading" data-testid="merge-settings">
      <h2 id="merge-settings-heading">Merge-Einstellungen</h2>
      @if (loadError(); as message) {
        <p class="field-error" role="alert" data-testid="merge-settings-error">{{ message }}</p>
      }
      @if (settings(); as current) {
        @if (canEdit()) {
          <form class="form" [formGroup]="form" (ngSubmit)="save()" novalidate data-testid="merge-settings-form">
            <label for="merge-order">Merge-Reihenfolge</label>
            <input id="merge-order" formControlName="order" autocomplete="off" data-testid="merge-order-input" />
            <p class="hint">Aliasse durch Komma getrennt, z. B. <code>assets, game-client</code>. Nicht genannte Repositories folgen alphabetisch.</p>
            <label for="merge-method">Merge-Methode</label>
            <select id="merge-method" formControlName="method" data-testid="merge-method-input">
              <option value="squash">squash</option>
              <option value="merge">merge</option>
              <option value="rebase">rebase</option>
            </select>
            <label class="checkbox">
              <input type="checkbox" formControlName="membersMayMerge" data-testid="members-may-merge-input" />
              Mitglieder dürfen Change Sets ihrer eigenen Jobs freigeben und mergen
            </label>
            @if (formError(); as message) {
              <p class="field-error" role="alert" data-testid="merge-settings-form-error">{{ message }}</p>
            }
            <button type="submit" [disabled]="saving()">Speichern</button>
          </form>
        } @else {
          <dl class="facts" data-testid="merge-settings-readonly">
            <dt>Reihenfolge</dt>
            <dd>{{ orderText(current) }}</dd>
            <dt>Methode</dt>
            <dd>{{ current.mergeMethod }}</dd>
            <dt>Mitglieder dürfen mergen</dt>
            <dd>{{ current.membersMayMerge ? "ja" : "nein" }}</dd>
          </dl>
        }
      }
    </section>
  `,
  styles: `
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 0.25rem 0.75rem;
    }
    .facts dd {
      margin: 0;
    }
    .checkbox {
      display: flex;
      gap: 0.5rem;
      align-items: center;
    }
    .hint {
      color: var(--muted-foreground);
    }
  `,
})
export class MergeSettingsSection implements OnInit {
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly settings = signal<MergeSettings | undefined>(undefined);
  protected readonly canEdit = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly formError = signal<string | null>(null);
  protected readonly saving = signal(false);

  protected readonly form = this.fb.group({
    order: "",
    method: DEFAULT_MERGE_METHOD,
    membersMayMerge: false,
  });

  ngOnInit(): void {
    this.api
      .getMergeSettings(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.settings.set(settings);
          this.form.reset({ order: settings.mergeOrder.join(", "), method: settings.mergeMethod, membersMayMerge: settings.membersMayMerge });
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, "Die Merge-Einstellungen konnten nicht geladen werden."));
        },
      });
    this.api
      .getWorkspace(this.workspaceId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (workspace) => {
          this.canEdit.set(workspace.role === "owner" || workspace.role === "admin");
        },
        error: () => {
          this.canEdit.set(false);
        },
      });
  }

  protected orderText(current: MergeSettings): string {
    return current.mergeOrder.length === 0 ? "alphabetisch" : current.mergeOrder.join(" → ");
  }

  /** Speichert die Einstellungen; der Server prüft erneut, ob die Aliasse zum Projekt gehören. */
  protected save(): void {
    this.formError.set(null);
    const parsed = UpdateMergeSettingsRequest.safeParse(this.payload());
    if (!parsed.success) {
      this.formError.set(parsed.error.issues[0]?.message ?? "Ungültige Eingabe.");
      return;
    }
    this.saving.set(true);
    this.api
      .updateMergeSettings(this.workspaceId(), this.projectId(), parsed.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.saving.set(false);
          this.settings.set(settings);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.formError.set(apiErrorMessage(error, "Die Merge-Einstellungen konnten nicht gespeichert werden."));
        },
      });
  }

  private payload(): UpdateMergeSettingsRequestInput {
    const value = this.form.getRawValue();
    const mergeOrder = value.order
      .split(",")
      .map((alias) => alias.trim())
      .filter((alias) => alias !== "");
    return { mergeOrder, mergeMethod: value.method, membersMayMerge: value.membersMayMerge };
  }
}
