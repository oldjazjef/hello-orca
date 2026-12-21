import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import type { KnowledgeLastScan } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { formatDateTime, t } from "../i18n/i18n";
import { Toasts } from "../ui/toasts";
import { KnowledgeApi } from "./knowledge-api";

/**
 * "Sources" of the knowledge base: what stage 1 reads (chat, references, repositories), the last scan and the button
 * that starts a new one (owners and admins).
 */
@Component({
  selector: "orca-knowledge-sources",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <section class="stack" aria-labelledby="knowledge-sources-view-heading" data-testid="knowledge-sources-view">
      <div>
        <h2 id="knowledge-sources-view-heading">{{ t("knowledge.sources.heading") }}</h2>
        <p class="hint">{{ t("knowledge.sources.description") }}</p>
      </div>
      <ul class="cards">
        <li class="card">
          <h3>{{ t("knowledge.sources.chat") }}</h3>
          <p class="hint">{{ t("knowledge.sources.chatText") }}</p>
        </li>
        <li class="card">
          <h3>{{ t("knowledge.sources.references") }}</h3>
          <p class="hint">{{ t("knowledge.sources.referencesText") }}</p>
        </li>
        <li class="card">
          <h3>{{ t("knowledge.sources.repos") }}</h3>
          <p class="hint">{{ t("knowledge.sources.reposText") }}</p>
        </li>
      </ul>
      <div class="card scan" data-testid="knowledge-scan">
        <h3>{{ t("knowledge.sources.scanHeading") }}</h3>
        <p class="hint">{{ t("knowledge.sources.scanText") }}</p>
        <p data-testid="knowledge-last-scan">
          @if (lastScan(); as scan) {
            {{ t("knowledge.sources.lastScan", { number: scan.jobNumber, date: formatTime(scan.at) }) }}
            <a [routerLink]="['/w', workspaceId(), 'p', projectId()]" [queryParams]="{ tab: 'chat', job: scan.jobId, view: null, entry: null }" queryParamsHandling="merge" data-testid="knowledge-scan-job">{{ t("knowledge.sources.openJob", { number: scan.jobNumber }) }}</a>
          } @else {
            <span class="hint">{{ t("knowledge.sources.neverScanned") }}</span>
          }
        </p>
        @if (canScan()) {
          <div class="inline-actions">
            <button type="button" class="btn btn-primary" [disabled]="scanning()" (click)="scan()" data-testid="knowledge-scan-button">
              {{ scanning() ? t("knowledge.sources.scanning") : t("knowledge.sources.scanNow") }}
            </button>
          </div>
        } @else {
          <p class="hint">{{ t("knowledge.sources.scanAdminOnly") }}</p>
        }
        @if (error(); as message) {
          <p class="field-error" role="alert" data-testid="knowledge-scan-error">{{ message }}</p>
        }
      </div>
      <p class="hint later" data-testid="knowledge-later">{{ t("knowledge.sources.later") }}</p>
    </section>
  `,
  styles: `
    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
      gap: calc(var(--spacing) * 3);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .card h3 {
      margin-block-end: calc(var(--spacing) * 1.5);
      font-size: var(--text-base);
    }
    .scan {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .later {
      font-style: italic;
    }
  `,
})
export class KnowledgeSources {
  private readonly api = inject(KnowledgeApi);
  private readonly toasts = inject(Toasts);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly lastScan = input<KnowledgeLastScan | null>(null);
  readonly canScan = input(false);
  /** A scan was started: the settings (with the last scan) have to be loaded again. */
  readonly scanned = output();

  protected readonly t = t;
  protected readonly scanning = signal(false);
  protected readonly error = signal<string | null>(null);

  protected formatTime(iso: string): string {
    return formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" });
  }

  protected scan(): void {
    this.scanning.set(true);
    this.error.set(null);
    this.api
      .scan(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (started) => {
          this.scanning.set(false);
          this.toasts.show(t("knowledge.sources.scanStarted", { number: started.jobNumber }), {
            label: t("knowledge.sources.openJob", { number: started.jobNumber }),
            commands: ["/w", this.workspaceId(), "p", this.projectId()],
            queryParams: { tab: "chat", job: started.jobId },
          });
          this.scanned.emit();
        },
        error: (error: unknown) => {
          this.scanning.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.sources.scanFailed")));
        },
      });
  }
}
