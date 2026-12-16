import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { DEFAULT_MERGE_METHOD, MergeSettings, type UpdateMergeSettingsRequestInput, UpdateMergeSettingsRequest } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { FormField } from "../ui/form-field";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";

/** Merge settings of a project (FR-MERGE-03/04): order, method, members may merge, auto-merge. Only owners and admins can edit. */
@Component({
  selector: "orca-merge-settings",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, FormField],
  template: `
    <section class="stack" aria-labelledby="merge-settings-heading" data-testid="merge-settings">
      <div>
        <h2 id="merge-settings-heading">{{ t("project.merge.heading") }}</h2>
        <p class="hint">{{ t("project.merge.description") }}</p>
      </div>
      @if (loadError(); as message) {
        <p class="field-error" role="alert" data-testid="merge-settings-error">{{ message }}</p>
      }
      @if (settings(); as current) {
        @if (canEdit()) {
          <form class="card form" [formGroup]="form" (ngSubmit)="save()" novalidate data-testid="merge-settings-form">
            <orca-form-field [label]="t('project.merge.orderLabel')" inputId="merge-order" [hint]="t('project.merge.orderHint')">
              <input id="merge-order" formControlName="order" autocomplete="off" data-testid="merge-order-input" />
            </orca-form-field>
            <orca-form-field [label]="t('project.merge.methodLabel')" inputId="merge-method">
              <select id="merge-method" formControlName="method" data-testid="merge-method-input">
                <option value="squash">squash</option>
                <option value="merge">merge</option>
                <option value="rebase">rebase</option>
              </select>
            </orca-form-field>
            <label class="checkbox">
              <input type="checkbox" formControlName="membersMayMerge" data-testid="members-may-merge-input" />
              {{ t("project.merge.membersMayMerge") }}
            </label>
            <label class="checkbox">
              <input type="checkbox" formControlName="autoMerge" data-testid="auto-merge-input" />
              <span>{{ t("project.merge.autoMerge") }}</span>
            </label>
            @if (formError(); as message) {
              <p class="field-error" role="alert" data-testid="merge-settings-form-error">{{ message }}</p>
            }
            <div class="save-bar">
              <button type="submit" class="btn btn-primary" [disabled]="saving()">{{ t("project.merge.save") }}</button>
            </div>
          </form>
        } @else {
          <dl class="card facts" data-testid="merge-settings-readonly">
            <dt>{{ t("project.merge.order") }}</dt>
            <dd>{{ orderText(current) }}</dd>
            <dt>{{ t("project.merge.method") }}</dt>
            <dd>{{ current.mergeMethod }}</dd>
            <dt>{{ t("project.merge.membersMayMergeShort") }}</dt>
            <dd>{{ current.membersMayMerge ? t("project.merge.yes") : t("project.merge.no") }}</dd>
            <dt>{{ t("project.merge.autoMergeShort") }}</dt>
            <dd data-testid="auto-merge-readonly">{{ current.autoMerge ? t("project.merge.yes") : t("project.merge.no") }}</dd>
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
  protected readonly t = t;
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
          this.loadError.set(apiErrorMessage(error, t("project.merge.loadFailed")));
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
    return current.mergeOrder.length === 0 ? t("project.merge.alphabetical") : current.mergeOrder.join(" → ");
  }

  /** Saves the settings; the server checks again that the aliases belong to the project. */
  protected save(): void {
    this.formError.set(null);
    const payload = this.payload();
    const parsed = UpdateMergeSettingsRequest.safeParse(payload);
    if (!parsed.success) {
      this.formError.set(this.issueMessage(payload.mergeOrder, parsed.error.issues[0]));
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
          this.formError.set(apiErrorMessage(error, t("project.merge.saveFailed")));
        },
      });
  }

  /** Maps the first schema issue to a message in the active language. */
  private issueMessage(order: readonly string[] | undefined, issue: { readonly path: readonly PropertyKey[] } | undefined): string {
    if (order !== undefined && new Set(order).size !== order.length) {
      return t("project.merge.errors.duplicateAlias");
    }
    return issue?.path[0] === "mergeOrder" ? t("project.merge.errors.invalidAlias") : t("project.merge.errors.invalid");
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
