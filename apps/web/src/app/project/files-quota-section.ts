import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FILES_QUOTA_MAX_BYTES, type FilesQuota } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { formatBytes } from "./project-files-section";

type QuotaUnit = "MB" | "GB";
const UNIT_BYTES: Record<QuotaUnit, number> = { MB: 1024 ** 2, GB: 1024 ** 3 };

/** Splits a size in bytes into a number and unit for the input (whole GB if it fits, else MB). */
export function quotaInputOf(bytes: number): { readonly value: number; readonly unit: QuotaUnit } {
  if (bytes >= UNIT_BYTES.GB && bytes % UNIT_BYTES.GB === 0) {
    return { value: bytes / UNIT_BYTES.GB, unit: "GB" };
  }
  return { value: Math.max(1, Math.round(bytes / UNIT_BYTES.MB)), unit: "MB" };
}

/** Bytes of an input, or `undefined` if it is not a whole number between 1 MB and the maximum. */
export function quotaBytesOf(value: number, unit: QuotaUnit): number | undefined {
  const bytes = value * UNIT_BYTES[unit];
  return Number.isInteger(value) && value >= 1 && bytes <= FILES_QUOTA_MAX_BYTES ? bytes : undefined;
}

/**
 * Space limit of the project's Files (project settings → Storage). Owners and admins can set it or go back to the
 * instance default; a limit below the current use only blocks new uploads.
 */
@Component({
  selector: "orca-files-quota",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack" aria-labelledby="files-quota-heading" data-testid="files-quota">
      <div>
        <h2 id="files-quota-heading">{{ t("project.quota.heading") }}</h2>
        <p class="hint">{{ t("project.quota.description") }}</p>
      </div>
      @if (error(); as message) {
        <p class="field-error" role="alert" data-testid="files-quota-error">{{ message }}</p>
      }
      @if (quota(); as current) {
        <form class="card form" (submit)="$event.preventDefault(); save(amount, unit)" data-testid="files-quota-form">
          <p data-testid="files-quota-usage">
            {{ t("project.quota.usage", { used: formatBytes(current.usedBytes), total: formatBytes(current.quotaBytes) }) }}
            <span class="hint">{{ current.isCustom ? t("project.quota.custom") : t("project.quota.default") }}</span>
          </p>
          <div class="row">
            <label>
              {{ t("project.quota.limit") }}
              <input #amount type="number" min="1" step="1" inputmode="numeric" [value]="initial(current).value" data-testid="files-quota-input" />
            </label>
            <label>
              {{ t("project.quota.unit") }}
              <select #unit [value]="initial(current).unit" data-testid="files-quota-unit">
                <option value="MB">MB</option>
                <option value="GB">GB</option>
              </select>
            </label>
          </div>
          <p class="hint">{{ t("project.quota.defaultHint", { size: formatBytes(current.defaultQuotaBytes) }) }}</p>
          @if (saved()) {
            <p class="hint" role="status" data-testid="files-quota-saved">{{ t("project.quota.saved") }}</p>
          }
          <div class="save-bar">
            <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="files-quota-save">{{ t("project.quota.save") }}</button>
            @if (current.isCustom) {
              <button type="button" class="btn btn-ghost" [disabled]="saving()" (click)="update(null)" data-testid="files-quota-reset">{{ t("project.quota.reset") }}</button>
            }
          </div>
        </form>
      }
    </section>
  `,
  styles: `
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 4);
    }
    label {
      display: grid;
      gap: calc(var(--spacing) * 1);
    }
  `,
})
export class FilesQuotaSection implements OnInit {
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly t = t;
  protected readonly formatBytes = formatBytes;
  protected initial(quota: FilesQuota): { readonly value: number; readonly unit: QuotaUnit } {
    return quotaInputOf(quota.quotaBytes);
  }
  protected readonly quota = signal<FilesQuota | undefined>(undefined);
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);
  protected readonly error = signal<string | undefined>(undefined);

  ngOnInit(): void {
    this.api
      .getFilesQuota(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (quota) => {
          this.quota.set(quota);
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("project.quota.loadFailed")));
        },
      });
  }

  protected save(amount: HTMLInputElement, unit: HTMLSelectElement): void {
    const bytes = quotaBytesOf(amount.valueAsNumber, unit.value === "GB" ? "GB" : "MB");
    if (bytes === undefined) {
      this.error.set(t("project.quota.invalid"));
      return;
    }
    this.update(bytes);
  }

  protected update(quotaBytes: number | null): void {
    this.error.set(undefined);
    this.saved.set(false);
    this.saving.set(true);
    this.api
      .setFilesQuota(this.workspaceId(), this.projectId(), { quotaBytes })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (quota) => {
          this.saving.set(false);
          this.quota.set(quota);
          this.saved.set(true);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.error.set(apiErrorMessage(error, t("project.quota.saveFailed")));
        },
      });
  }
}
