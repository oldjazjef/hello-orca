import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { DEFAULT_MERGE_METHOD, MergeSettings, type UpdateMergeSettingsRequestInput, UpdateMergeSettingsRequest } from "@orca/protocol";
import { FormField } from "../ui/form-field";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";

/** Merge-Einstellungen eines Projekts (FR-MERGE-03/04): Reihenfolge, Methode, Mitglieder dürfen mergen, Auto-Merge. Nur Owner und Admins bearbeiten. */
@Component({
  selector: "orca-merge-settings",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FormField],
  template: `
    <section class="stack" aria-labelledby="merge-settings-heading" data-testid="merge-settings">
      <div>
        <h2 id="merge-settings-heading">Merge-Einstellungen</h2>
        <p class="hint">Wie Change Sets mehrerer Repositories zusammengeführt werden.</p>
      </div>
      @if (loadError(); as message) {
        <p class="field-error" role="alert" data-testid="merge-settings-error">{{ message }}</p>
      }
      @if (settings(); as current) {
        @if (canEdit()) {
          <form class="card form" [formGroup]="form" (ngSubmit)="save()" novalidate data-testid="merge-settings-form">
            <orca-form-field label="Merge-Reihenfolge" inputId="merge-order" hint="Aliasse durch Komma getrennt, z. B. assets, game-client. Nicht genannte Repositories folgen alphabetisch.">
              <input id="merge-order" formControlName="order" autocomplete="off" data-testid="merge-order-input" />
            </orca-form-field>
            <orca-form-field label="Merge-Methode" inputId="merge-method">
              <select id="merge-method" formControlName="method" data-testid="merge-method-input">
                <option value="squash">squash</option>
                <option value="merge">merge</option>
                <option value="rebase">rebase</option>
              </select>
            </orca-form-field>
            <label class="checkbox">
              <input type="checkbox" formControlName="membersMayMerge" data-testid="members-may-merge-input" />
              Mitglieder dürfen Change Sets ihrer eigenen Jobs freigeben und mergen
            </label>
            <label class="checkbox">
              <input type="checkbox" formControlName="autoMerge" data-testid="auto-merge-input" />
              <span>
                Automatisch mergen: hello-orca mergt fertige Change Sets selbst, sobald sie mergebar sind und alle Checks grün. Bei Plänen erst, wenn alle Teilaufgaben fertig sind. Konflikte und rote Checks meldet hello-orca im Chat.
              </span>
            </label>
            @if (formError(); as message) {
              <p class="field-error" role="alert" data-testid="merge-settings-form-error">{{ message }}</p>
            }
            <div class="save-bar">
              <button type="submit" class="btn btn-primary" [disabled]="saving()">Speichern</button>
            </div>
          </form>
        } @else {
          <dl class="card facts" data-testid="merge-settings-readonly">
            <dt>Reihenfolge</dt>
            <dd>{{ orderText(current) }}</dd>
            <dt>Methode</dt>
            <dd>{{ current.mergeMethod }}</dd>
            <dt>Mitglieder dürfen mergen</dt>
            <dd>{{ current.membersMayMerge ? "ja" : "nein" }}</dd>
            <dt>Automatisch mergen</dt>
            <dd data-testid="auto-merge-readonly">{{ current.autoMerge ? "ja" : "nein" }}</dd>
          </dl>
        }
      }
    </section>
  `,
  styles: `
    .facts {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: calc(var(--spacing) * 2) calc(var(--spacing) * 4);
      margin: 0;
    }
    .facts dt {
      color: var(--muted-foreground);
    }
    .facts dd {
      margin: 0;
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
    autoMerge: false,
  });

  ngOnInit(): void {
    this.api
      .getMergeSettings(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.settings.set(settings);
          this.form.reset({ order: settings.mergeOrder.join(", "), method: settings.mergeMethod, membersMayMerge: settings.membersMayMerge, autoMerge: settings.autoMerge });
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
    return { mergeOrder, mergeMethod: value.method, membersMayMerge: value.membersMayMerge, autoMerge: value.autoMerge };
  }
}
