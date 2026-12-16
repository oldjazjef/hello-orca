import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import type { ServerUpdateStatus } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { formatDateTime } from "./admin-format";
import { UpdateNotice } from "./update-notice";

/** Update notice on the server status page: newer release, order of the update (server, hosts, clients), check now. */
@Component({
  selector: "orca-update-card",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (notice.status(); as status) {
      <section class="card update" [class.available]="status.state === 'available'" data-testid="update-card" [attr.data-state]="status.state">
        @if (status.state === "available") {
          <h3 data-testid="update-title">{{ t("admin.update.available", { latest: status.latestVersion ?? "" }) }}</h3>
          <p>{{ t("admin.update.availableDetail", { current: status.currentVersion, published: dateTime(status.publishedAt) }) }}</p>
          <p class="steps-heading">{{ t("admin.update.stepsHeading") }}</p>
          <ol class="steps">
            <li>{{ t("admin.update.stepServer") }}</li>
            <li>{{ t("admin.update.stepHosts") }}</li>
            <li>{{ t("admin.update.stepClients") }}</li>
          </ol>
        } @else {
          <p data-testid="update-text" [class.error]="status.state === 'failed'">{{ summary(status) }}</p>
        }
        <div class="inline-actions">
          @if (status.state === "available" && status.releaseUrl; as url) {
            <a class="btn btn-sm btn-primary" [href]="url" target="_blank" rel="noopener" data-testid="update-release">{{ t("admin.update.releaseNotes") }}</a>
          }
          @if (status.state === "available") {
            <a class="btn btn-sm" [href]="status.guideUrl" target="_blank" rel="noopener" data-testid="update-guide">{{ t("admin.update.guide") }}</a>
          }
          @if (status.state !== "disabled") {
            <button type="button" class="btn btn-sm" [disabled]="notice.checking()" [attr.aria-busy]="notice.checking()" data-testid="update-check" (click)="notice.checkNow()">
              {{ notice.checking() ? t("admin.update.checking") : t("admin.update.checkNow") }}
            </button>
          }
          @if (status.checkedAt; as checkedAt) {
            <span class="hint">{{ t("admin.update.checkedAt", { time: dateTime(checkedAt) }) }}</span>
          }
        </div>
        @if (status.state !== "disabled") {
          <p class="hint">{{ t("admin.update.privacy") }}</p>
        }
      </section>
    }
  `,
  styles: `
    .update {
      display: grid;
      gap: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 4);
    }
    .update.available {
      border-color: var(--success-fg);
      background: color-mix(in oklab, var(--success-bg) 45%, var(--card));
    }
    h3,
    p,
    ol {
      margin: 0;
    }
    .steps-heading {
      font-weight: 600;
    }
    .steps {
      display: grid;
      gap: var(--spacing);
      padding-inline-start: 1.25rem;
    }
  `,
})
export class UpdateCard {
  protected readonly t = t;
  protected readonly notice = inject(UpdateNotice);

  constructor() {
    this.notice.watch();
  }

  protected dateTime(iso: string | null): string {
    return formatDateTime(iso);
  }

  protected summary(status: ServerUpdateStatus): string {
    switch (status.state) {
      case "current":
        return t("admin.update.current", { current: status.currentVersion });
      case "pending":
        return t("admin.update.pending");
      case "development":
        return status.latestVersion === null
          ? t("admin.update.developmentNoRelease", { current: status.currentVersion })
          : t("admin.update.development", { current: status.currentVersion, latest: status.latestVersion });
      case "failed":
        return t("admin.update.failed", { error: status.error ?? "" });
      case "disabled":
        return t("admin.update.disabled");
      case "available":
        return t("admin.update.available", { latest: status.latestVersion ?? "" });
    }
  }
}
