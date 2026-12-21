import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, output, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideBlocks, lucideBookOpen, lucideGem, lucideGlobe, lucidePlug, lucideSquareKanban } from "@ng-icons/lucide";
import type { ConnectorSource, KnowledgeSourceTestResponse, KnowledgeSyncRun } from "@orca/protocol";
import type { Observable } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { describeSchedule, nextRunText } from "../schedules/schedule-text";
import { formatDateTime, formatNumber, t } from "../i18n/i18n";
import { Pill } from "../ui/pill";
import { KnowledgeConnectorsApi } from "./knowledge-connectors-api";
import { connectorIcon, isRunActive, runStatusLabel, runStatusVariant, runSummary, sourceStatus, triggerLabel, webhookUrl } from "./knowledge-source-model";
import { KnowledgeUsage } from "./knowledge-source-usage";
import { KnowledgeWebhookInfo } from "./knowledge-webhook-info";

const NOW_TICK_MS = 30_000;

/**
 * One source in detail: settings at a glance, cost counters, actions (sync now, cancel, test, edit, rotate the webhook token,
 * delete with confirmation) and the history of runs with their errors.
 */
@Component({
  selector: "orca-knowledge-source-detail",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Pill, RouterLink, KnowledgeUsage, KnowledgeWebhookInfo, NgIcon],
  providers: [provideIcons({ lucideBlocks, lucideBookOpen, lucideGem, lucideGlobe, lucidePlug, lucideSquareKanban })],
  template: `
    @let current = source();
    <header class="head">
      <div class="title">
        <ng-icon class="icon" [name]="icon()" aria-hidden="true" />
        <div>
          <h3 data-testid="source-detail-title">{{ current.name }}</h3>
          <p class="hint">{{ current.connectorName }}</p>
        </div>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" (click)="closed.emit()" data-testid="source-detail-close">{{ t("knowledge.detail.close") }}</button>
    </header>

    <div class="badges">
      <orca-pill [variant]="status().variant" data-testid="source-detail-status">{{ status().label }}</orca-pill>
      @if (current.lastSync?.truncated) {
        <orca-pill variant="warning">{{ t("knowledge.connectors.truncated") }}</orca-pill>
      }
      @if (current.webhookEnabled) {
        <orca-pill variant="purple">{{ t("knowledge.connectors.webhookOn") }}</orca-pill>
      }
    </div>

    @if (activeRun(); as run) {
      <p class="banner" role="status" data-testid="source-active-run">
        {{ run.status === "queued" ? t("knowledge.connectors.runQueuedBanner") : t("knowledge.connectors.runRunningBanner") }}
        @if (canManage()) {
          <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="cancel(run)" data-testid="source-cancel-run">{{ t("knowledge.connectors.cancelRun") }}</button>
        }
      </p>
    }

    @if (canManage()) {
      <div class="actions" data-testid="source-actions">
        <button type="button" class="btn btn-primary" [disabled]="busy() || activeRun() !== null || !current.enabled" (click)="sync()" data-testid="source-sync">{{ t("knowledge.connectors.syncNow") }}</button>
        <button type="button" class="btn" [disabled]="busy() || testing()" (click)="test()" data-testid="source-test-saved">{{ testing() ? t("knowledge.connectors.dialog.testing") : t("knowledge.connectors.dialog.test") }}</button>
        <button type="button" class="btn" (click)="edit.emit()" data-testid="source-edit">{{ t("knowledge.connectors.edit") }}</button>
      </div>
    }
    @if (testResult(); as result) {
      <p [class]="result.ok ? 'ok' : 'field-error'" role="status" data-testid="source-test-result">
        {{ result.ok ? (result.sampleTitle === null ? t("knowledge.connectors.dialog.testOk") : t("knowledge.connectors.dialog.testOkSample", { title: result.sampleTitle })) : (result.error ?? t("knowledge.connectors.dialog.testFailed")) }}
      </p>
    }
    @if (error(); as message) {
      <p class="field-error" role="alert" data-testid="source-detail-error">{{ message }}</p>
    }

    <section class="block" [attr.aria-label]="t('knowledge.connectors.detail.overview')">
      <dl class="facts">
        <dt>{{ t("knowledge.connectors.detail.host") }}</dt>
        <dd>{{ current.hostName ?? t("knowledge.connectors.dialog.hostAny") }}</dd>
        <dt>{{ t("knowledge.connectors.detail.schedule") }}</dt>
        <dd>{{ current.schedule === null ? t("knowledge.connectors.schedule.manual") : describe(current) }}</dd>
        <dt>{{ t("knowledge.connectors.detail.next") }}</dt>
        <dd data-testid="source-next-sync">{{ current.enabled && current.nextSyncAt !== null ? nextRun(current.nextSyncAt) : t("knowledge.connectors.detail.noNext") }}</dd>
        <dt>{{ t("knowledge.connectors.detail.network") }}</dt>
        <dd>{{ current.networkMode === "open" ? t("knowledge.connectors.dialog.networkOpen") : t("knowledge.connectors.dialog.networkAllowlist") }}</dd>
        <dt>{{ t("knowledge.connectors.detail.agent") }}</dt>
        <dd>{{ current.extractionAgentHandle === null ? t("knowledge.connectors.dialog.agentDefault") : "@" + current.extractionAgentHandle }}</dd>
        <dt>{{ t("knowledge.connectors.detail.documents") }}</dt>
        <dd>
          <button type="button" class="link-button" (click)="documents.emit()" data-testid="source-open-documents">
            {{ t("knowledge.connectors.detail.documentsCount", { count: current.counters.documents, pending: current.counters.pendingExtraction }) }}
          </button>
        </dd>
      </dl>
    </section>

    <section class="block" [attr.aria-label]="t('knowledge.connectors.detail.limits')">
      <h4>{{ t("knowledge.connectors.detail.limits") }}</h4>
      <div class="usage">
        <orca-knowledge-usage [label]="t('knowledge.connectors.usage.jobs')" [used]="current.counters.extractionJobsToday" [limit]="current.limits.maxExtractionJobsPerDay" />
        <orca-knowledge-usage [label]="t('knowledge.connectors.usage.chars')" [used]="current.counters.charsToday" [limit]="current.limits.maxCharsPerDay" />
      </div>
      <p class="hint">{{ t("knowledge.connectors.detail.perSync", { count: current.limits.maxDocumentsPerSync }) }} · {{ t("knowledge.connectors.detail.totals", { syncs: current.counters.syncsTotal, jobs: current.counters.extractionJobsTotal }) }}</p>
    </section>

    @if (current.webhookEnabled || newToken() !== null) {
      <section class="block" [attr.aria-label]="t('knowledge.connectors.webhook.heading')">
        <h4>{{ t("knowledge.connectors.webhook.heading") }}</h4>
        @if (newToken(); as token) {
          <orca-knowledge-webhook-info [url]="url()" [token]="token" />
        } @else {
          <p class="hint">{{ t("knowledge.connectors.webhook.existing") }} <code>{{ url() }}</code></p>
        }
        @if (canManage()) {
          @if (confirming() === "token") {
            <div class="confirm" role="group" data-testid="source-token-confirm">
              <span>{{ t("knowledge.connectors.webhook.rotateConfirm") }}</span>
              <button type="button" class="btn btn-sm btn-destructive" [disabled]="busy()" (click)="rotate()" data-testid="source-token-rotate-confirm">{{ t("knowledge.connectors.webhook.rotate") }}</button>
              <button type="button" class="btn btn-sm btn-ghost" (click)="confirming.set(null)">{{ t("knowledge.form.cancel") }}</button>
            </div>
          } @else {
            <button type="button" class="btn btn-sm" (click)="confirming.set('token')" data-testid="source-token-rotate">{{ t("knowledge.connectors.webhook.rotate") }}</button>
          }
        }
      </section>
    }

    <section class="block" [attr.aria-label]="t('knowledge.connectors.detail.runs')">
      <h4>{{ t("knowledge.connectors.detail.runs") }}</h4>
      @if (runsError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
      <ol class="runs" data-testid="source-runs">
        @for (run of runs(); track run.id) {
          <li class="run" [class.run--failed]="run.status === 'failed'" data-testid="source-run">
            <div class="run-head">
              <orca-pill [variant]="runVariant(run)">{{ runLabel(run) }}</orca-pill>
              <span class="run-trigger">{{ trigger(run.trigger) }}{{ run.mode === "test" ? " · " + t("knowledge.connectors.trigger.testMode") : "" }}</span>
              <span class="hint run-time">{{ when(run) }}</span>
            </div>
            @if (run.mode === "sync" && run.status !== "queued") {
              <p class="hint">{{ summary(run) }}@if (run.truncated) { · {{ t("knowledge.connectors.truncated") }} }@if (duration(run); as text) { · {{ text }} }</p>
            }
            @if (run.error; as message) {
              <pre class="run-error" data-testid="source-run-error">{{ message }}</pre>
            }
            @if (run.extractionJobId !== null && run.extractionJobNumber !== null) {
              <a [routerLink]="['/w', workspaceId(), 'p', projectId()]" [queryParams]="{ tab: 'chat', job: run.extractionJobId, view: null, entry: null }" queryParamsHandling="merge">{{ t("knowledge.connectors.extractionJob", { number: run.extractionJobNumber }) }}</a>
            } @else if (run.extractionSkipped; as reason) {
              <p class="hint">{{ t("knowledge.connectors.extractionSkipped", { reason }) }}</p>
            }
          </li>
        } @empty {
          <li class="hint">{{ runsLoaded() ? t("knowledge.connectors.detail.noRuns") : t("knowledge.list.loading") }}</li>
        }
      </ol>
    </section>

    @if (canManage()) {
      <section class="block danger">
        @if (confirming() === "delete") {
          <div class="confirm" role="group" data-testid="source-delete-confirm">
            <span>{{ t("knowledge.connectors.deleteConfirm", { name: current.name }) }}</span>
            <button type="button" class="btn btn-sm btn-destructive" [disabled]="busy()" (click)="remove()" data-testid="source-delete-confirm-button">{{ t("knowledge.connectors.delete") }}</button>
            <button type="button" class="btn btn-sm btn-ghost" (click)="confirming.set(null)">{{ t("knowledge.form.cancel") }}</button>
          </div>
        } @else {
          <button type="button" class="btn btn-sm btn-destructive" (click)="confirming.set('delete')" data-testid="source-delete">{{ t("knowledge.connectors.delete") }}</button>
        }
      </section>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 4);
      min-inline-size: 0;
    }
    .head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: calc(var(--spacing) * 3);
    }
    .title {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      min-inline-size: 0;
    }
    .title h3 {
      font-size: var(--text-lg);
      overflow-wrap: anywhere;
    }
    .title p {
      margin: 0;
    }
    .icon {
      flex: none;
      font-size: 1.75rem;
      color: var(--primary);
    }
    .badges,
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
    .banner {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
      background: var(--info-bg);
      color: var(--info-fg);
      font-size: var(--text-sm);
    }
    .ok {
      margin: 0;
      color: var(--success-fg);
      font-weight: 600;
    }
    .block {
      display: grid;
      gap: calc(var(--spacing) * 2.5);
      padding-block-start: calc(var(--spacing) * 3);
      border-block-start: var(--border-width) solid var(--border);
    }
    .block h4 {
      font-size: var(--text-sm);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted-foreground);
    }
    .facts {
      display: grid;
      grid-template-columns: max-content minmax(0, 1fr);
      gap: calc(var(--spacing) * 1.5) calc(var(--spacing) * 4);
      margin: 0;
      font-size: var(--text-sm);
    }
    .facts dt {
      color: var(--muted-foreground);
    }
    .facts dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .usage {
      display: grid;
      gap: calc(var(--spacing) * 3);
    }
    .link-button {
      padding: 0;
      border: 0;
      background: none;
      color: var(--primary);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .link-button:hover {
      text-decoration: underline;
    }
    .runs {
      display: grid;
      gap: calc(var(--spacing) * 2.5);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .run {
      display: grid;
      gap: calc(var(--spacing) * 1);
      padding: calc(var(--spacing) * 2.5) calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
    }
    .run--failed {
      border-color: color-mix(in oklch, var(--danger-fg) 45%, var(--border));
    }
    .run p {
      margin: 0;
    }
    .run-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .run-trigger {
      font-size: var(--text-sm);
      font-weight: 600;
    }
    .run-time {
      margin-inline-start: auto;
    }
    .run-error {
      margin: 0;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
      background: var(--danger-bg);
      color: var(--danger-fg);
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .confirm {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      font-size: var(--text-sm);
    }
    code {
      overflow-wrap: anywhere;
      font-size: var(--text-xs);
    }
  `,
})
export class KnowledgeSourceDetail {
  private readonly api = inject(KnowledgeConnectorsApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly source = input.required<ConnectorSource>();
  readonly canManage = input(false);
  /** Changes when the server says the sources changed (realtime): the runs are loaded again. */
  readonly refreshTick = input(0);
  /** A webhook token from the dialog that created or edited the source (shown once). */
  readonly freshToken = input<string | null>(null);

  readonly closed = output();
  readonly edit = output();
  readonly documents = output();
  /** Something changed on the server (sync started, deleted …): the list reloads. */
  readonly changed = output();
  readonly deleted = output();

  protected readonly t = t;
  protected readonly runs = signal<readonly KnowledgeSyncRun[]>([]);
  protected readonly runsLoaded = signal(false);
  protected readonly runsError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly testing = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly testResult = signal<KnowledgeSourceTestResponse | null>(null);
  protected readonly confirming = signal<"token" | "delete" | null>(null);
  protected readonly rotatedToken = signal<string | null>(null);
  private readonly now = signal(Date.now());

  private readonly sourceId = computed(() => this.source().id);
  protected readonly newToken = computed(() => this.rotatedToken() ?? this.freshToken());
  protected readonly icon = computed(() => connectorIcon(this.source().connectorId));
  protected readonly status = computed(() => sourceStatus(this.source()));
  protected readonly url = computed(() => webhookUrl(window.location.origin, this.source().webhookPath));
  protected readonly activeRun = computed(() => this.runs().find((run) => isRunActive(run)) ?? (isRunActive(this.source().lastSync) ? this.source().lastSync : null));

  constructor() {
    const timer = setInterval(() => {
      this.now.set(Date.now());
    }, NOW_TICK_MS);
    this.destroyRef.onDestroy(() => {
      clearInterval(timer);
    });
    effect(() => {
      // A different source or a change report: the history is loaded again.
      this.sourceId();
      this.refreshTick();
      untracked(() => {
        this.loadRuns();
      });
    });
    effect(() => {
      this.sourceId();
      untracked(() => {
        this.testResult.set(null);
        this.rotatedToken.set(null);
        this.confirming.set(null);
        this.error.set(null);
      });
    });
  }

  private loadRuns(): void {
    this.api
      .listRuns(this.workspaceId(), this.projectId(), this.source().id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.runs.set(response.runs);
          this.runsLoaded.set(true);
          this.runsError.set(null);
        },
        error: (error: unknown) => {
          this.runsLoaded.set(true);
          this.runsError.set(apiErrorMessage(error, t("knowledge.connectors.detail.runsFailed")));
        },
      });
  }

  protected trigger(value: "manual" | "schedule" | "webhook" | "test"): string {
    return triggerLabel(value);
  }

  protected describe(source: ConnectorSource): string {
    return source.schedule === null ? "" : describeSchedule(source.schedule, source.timezone);
  }

  protected nextRun(iso: string): string {
    return nextRunText(iso, this.now());
  }

  protected runLabel(run: KnowledgeSyncRun): string {
    return runStatusLabel(run.status);
  }

  protected runVariant(run: KnowledgeSyncRun) {
    return runStatusVariant(run.status);
  }

  protected summary(run: KnowledgeSyncRun): string {
    return run.status === "failed" && run.seen === 0 ? t("knowledge.connectors.noDocuments") : `${t("knowledge.connectors.runSeen", { count: formatNumber(run.seen) })} · ${runSummary(run)}`;
  }

  protected when(run: KnowledgeSyncRun): string {
    return formatDateTime(run.startedAt ?? run.createdAt, { dateStyle: "medium", timeStyle: "short" });
  }

  protected duration(run: KnowledgeSyncRun): string | null {
    if (run.startedAt === null || run.finishedAt === null) {
      return null;
    }
    const seconds = Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000));
    return seconds < 60 ? t("knowledge.connectors.seconds", { count: seconds }) : t("knowledge.connectors.minutes", { count: Math.round(seconds / 60) });
  }

  private act<T>(request: Observable<T>, failed: string, done: (value: T) => void): void {
    this.busy.set(true);
    this.error.set(null);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (value) => {
        this.busy.set(false);
        done(value);
      },
      error: (error: unknown) => {
        this.busy.set(false);
        this.error.set(apiErrorMessage(error, failed));
      },
    });
  }

  protected sync(): void {
    this.act(this.api.syncSource(this.workspaceId(), this.projectId(), this.source().id), t("knowledge.connectors.syncFailed"), () => {
      this.loadRuns();
      this.changed.emit();
    });
  }

  protected cancel(run: KnowledgeSyncRun): void {
    this.act(this.api.cancelRun(this.workspaceId(), this.projectId(), this.source().id, run.id), t("knowledge.connectors.cancelFailed"), () => {
      this.loadRuns();
      this.changed.emit();
    });
  }

  protected test(): void {
    this.testing.set(true);
    this.testResult.set(null);
    this.error.set(null);
    this.api
      .testSource(this.workspaceId(), this.projectId(), this.source().id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.testing.set(false);
          this.testResult.set(result);
          this.loadRuns();
        },
        error: (error: unknown) => {
          this.testing.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.connectors.dialog.testFailed")));
        },
      });
  }

  protected rotate(): void {
    this.act(this.api.rotateWebhookToken(this.workspaceId(), this.projectId(), this.source().id), t("knowledge.connectors.webhook.rotateFailed"), (saved) => {
      this.confirming.set(null);
      this.rotatedToken.set(saved.webhookToken);
      this.changed.emit();
    });
  }

  protected remove(): void {
    this.act(this.api.deleteSource(this.workspaceId(), this.projectId(), this.source().id), t("knowledge.connectors.deleteFailed"), () => {
      this.confirming.set(null);
      this.deleted.emit();
    });
  }
}
