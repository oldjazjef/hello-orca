import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, output, signal, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideBlocks, lucideBookOpen, lucideFolderTree, lucideGem, lucideGlobe, lucideHardDrive, lucideNotebook, lucidePlug, lucideSquareKanban } from "@ng-icons/lucide";
import type { ConnectorSource, KnowledgeLastScan, KnowledgeSourceListResponse, KnowledgeSourceSaved } from "@orca/protocol";
import { debounceTime, filter } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { formatDateTime, t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";
import { nextRunText } from "../schedules/schedule-text";
import { Pill } from "../ui/pill";
import { Toasts } from "../ui/toasts";
import { KnowledgeApi } from "./knowledge-api";
import { KnowledgeConnectorsApi } from "./knowledge-connectors-api";
import { KnowledgeMaintenance } from "./knowledge-maintenance";
import { KnowledgeSourceDetail } from "./knowledge-source-detail";
import { KnowledgeSourceDialog } from "./knowledge-source-dialog";
import { KnowledgeSourceDocuments } from "./knowledge-source-documents";
import { connectorIcon, runSummary, sourceStatus } from "./knowledge-source-model";
import { KnowledgeUsage } from "./knowledge-source-usage";

/** Where the sources view is: the open source, and the documents view (all sources or one) with the open document. */
export interface SourcesNav {
  readonly source: string | null;
  readonly docs: boolean;
  readonly doc: string | null;
}

const RELOAD_DEBOUNCE_MS = 300;

/**
 * "Sources" of the knowledge base: what stage 1 reads (chat, references, repositories) with the scan, the connected sources
 * of stage 3 (Confluence, Jira, websites, Obsidian, MCP … with status, counters, schedule and cost limits), their documents,
 * and the maintenance ("Wissenspflege"). Owners and admins add and change sources, members read.
 */
@Component({
  selector: "orca-knowledge-sources",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, Pill, NgIcon, KnowledgeUsage, KnowledgeSourceDetail, KnowledgeSourceDialog, KnowledgeSourceDocuments, KnowledgeMaintenance],
  providers: [provideIcons({ lucideBlocks, lucideBookOpen, lucideFolderTree, lucideGem, lucideGlobe, lucideHardDrive, lucideNotebook, lucidePlug, lucideSquareKanban })],
  template: `
    <section class="stack" aria-labelledby="knowledge-sources-view-heading" data-testid="knowledge-sources-view">
      @if (nav().docs) {
        <orca-knowledge-source-documents
          [workspaceId]="workspaceId()"
          [projectId]="projectId()"
          [sources]="sources()"
          [sourceId]="nav().source"
          [docId]="nav().doc"
          [refreshTick]="tick()"
          (sourceChange)="navChange.emit({ source: $event, doc: null })"
          (docSelect)="navChange.emit({ doc: $event })"
          (openEntry)="entrySelect.emit($event)"
          (back)="navChange.emit({ docs: false, doc: null })"
        />
      } @else {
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

        <div class="split" [class.split--detail]="selected() !== undefined" data-testid="knowledge-connected">
          <div class="list-col">
            <div class="section-head">
              <div>
                <h2 id="knowledge-connected-heading">{{ t("knowledge.connectors.heading") }}</h2>
                <p class="hint">{{ t("knowledge.connectors.description") }}</p>
              </div>
              <div class="inline-actions">
                <button type="button" class="btn" (click)="navChange.emit({ docs: true, source: null, doc: null })" data-testid="sources-all-documents">{{ t("knowledge.connectors.allDocuments") }}</button>
                @if (canScan()) {
                  <button type="button" class="btn btn-primary" [disabled]="catalog() === undefined" (click)="dialog.set('create')" data-testid="source-add">{{ t("knowledge.connectors.add") }}</button>
                }
              </div>
            </div>
            @if (loadError(); as message) {
              <p class="field-error" role="alert" data-testid="sources-load-error">{{ message }}</p>
            }
            @if (catalog(); as data) {
              @if (data.sources.length === 0) {
                <div class="card card--dashed empty" data-testid="sources-empty">
                  <p>{{ t("knowledge.connectors.empty") }}</p>
                  <p class="hint">{{ canScan() ? t("knowledge.connectors.emptyHint") : t("knowledge.connectors.emptyMember") }}</p>
                </div>
              } @else {
                <ul class="sources" aria-labelledby="knowledge-connected-heading" data-testid="sources-list">
                  @for (source of data.sources; track source.id) {
                    <li>
                      <button type="button" class="source" [class.selected]="source.id === nav().source" [attr.aria-current]="source.id === nav().source ? 'true' : null" (click)="navChange.emit({ source: source.id })" data-testid="source-card">
                        <span class="source-head">
                          <ng-icon class="icon" [name]="icon(source)" aria-hidden="true" />
                          <span class="source-title">
                            <span class="source-name">{{ source.name }}</span>
                            <span class="hint">{{ source.connectorName }}</span>
                          </span>
                          <orca-pill [variant]="status(source).variant" data-testid="source-status">{{ status(source).label }}</orca-pill>
                        </span>
                        <span class="source-sync hint" data-testid="source-last-sync">{{ lastSyncText(source) }}</span>
                        <span class="source-counters">
                          <span class="counter">
                            <strong>{{ source.counters.documents }}</strong>
                            <span class="hint">{{ t("knowledge.connectors.documentsLabel") }}</span>
                            @if (source.counters.pendingExtraction > 0) {
                              <orca-pill variant="warning">{{ t("knowledge.connectors.pending", { count: source.counters.pendingExtraction }) }}</orca-pill>
                            }
                          </span>
                          <orca-knowledge-usage [label]="t('knowledge.connectors.usage.jobs')" [used]="source.counters.extractionJobsToday" [limit]="source.limits.maxExtractionJobsPerDay" />
                          <orca-knowledge-usage [label]="t('knowledge.connectors.usage.chars')" [used]="source.counters.charsToday" [limit]="source.limits.maxCharsPerDay" />
                        </span>
                        <span class="source-next hint" data-testid="source-next">{{ nextText(source) }}</span>
                      </button>
                    </li>
                  }
                </ul>
              }
            } @else if (loadError() === null) {
              <p class="hint" role="status">{{ t("knowledge.list.loading") }}</p>
            }
          </div>
          @if (selected(); as source) {
            <aside class="detail-col" [attr.aria-label]="source.name" data-testid="source-detail-panel">
              <orca-knowledge-source-detail
                [workspaceId]="workspaceId()"
                [projectId]="projectId()"
                [source]="source"
                [canManage]="canScan()"
                [refreshTick]="tick()"
                [freshToken]="freshTokenFor(source.id)"
                (closed)="navChange.emit({ source: null })"
                (edit)="dialog.set('edit')"
                (documents)="navChange.emit({ docs: true, doc: null })"
                (changed)="reload()"
                (deleted)="onDeleted()"
              />
            </aside>
          }
        </div>

        <orca-knowledge-maintenance [workspaceId]="workspaceId()" [projectId]="projectId()" [canManage]="canScan()" (changed)="maintenanceChanged.emit()" />
      }
    </section>

    @if (dialog() !== null && catalog(); as data) {
      <orca-knowledge-source-dialog
        [workspaceId]="workspaceId()"
        [projectId]="projectId()"
        [mode]="dialog() === 'edit' ? 'edit' : 'create'"
        [source]="dialog() === 'edit' ? (selected() ?? null) : null"
        [catalog]="data"
        (saved)="onSaved($event)"
        (closed)="dialog.set(null)"
      />
    }
  `,
  styles: `
    .section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: calc(var(--spacing) * 3);
    }
    .inline-actions {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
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
    .split {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: calc(var(--spacing) * 6);
      align-items: start;
      margin-block-start: calc(var(--spacing) * 3);
    }
    .split--detail {
      grid-template-columns: minmax(0, 1fr) minmax(0, 32rem);
    }
    .list-col {
      display: grid;
      gap: calc(var(--spacing) * 4);
      min-inline-size: 0;
    }
    .detail-col {
      position: sticky;
      inset-block-start: 0;
      max-block-size: calc(100dvh - var(--header-height) - 8rem);
      overflow-y: auto;
      padding: calc(var(--spacing) * 4) calc(var(--spacing) * 5);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-xs);
    }
    .empty p {
      margin: 0;
    }
    .sources {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(21rem, 1fr));
      gap: calc(var(--spacing) * 3);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .source {
      display: grid;
      gap: calc(var(--spacing) * 3);
      align-content: start;
      inline-size: 100%;
      block-size: 100%;
      padding: calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      color: var(--card-foreground);
      font: inherit;
      text-align: start;
      cursor: pointer;
      box-shadow: var(--shadow-xs);
    }
    .source:hover {
      border-color: var(--input);
    }
    .source.selected {
      border-color: var(--primary);
      box-shadow: 0 0 0 var(--border-width) var(--primary);
    }
    .source-head {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
    }
    .icon {
      flex: none;
      font-size: 1.5rem;
      color: var(--primary);
    }
    .source-title {
      display: grid;
      flex: 1;
      min-inline-size: 0;
    }
    .source-name {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .source-counters {
      display: grid;
      gap: calc(var(--spacing) * 2.5);
    }
    .counter {
      display: flex;
      align-items: baseline;
      gap: calc(var(--spacing) * 2);
    }
    .counter strong {
      font-size: var(--text-lg);
      font-variant-numeric: tabular-nums;
    }
    @media (max-width: 64rem) {
      .split--detail {
        grid-template-columns: minmax(0, 1fr);
      }
      .detail-col {
        position: fixed;
        inset: 0;
        z-index: 40;
        max-block-size: none;
        border-radius: 0;
      }
    }
  `,
})
export class KnowledgeSources implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly connectors = inject(KnowledgeConnectorsApi);
  private readonly toasts = inject(Toasts);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly lastScan = input<KnowledgeLastScan | null>(null);
  /** Owners and admins: scan, add, change and sync sources. */
  readonly canScan = input(false);
  readonly nav = input<SourcesNav>({ source: null, docs: false, doc: null });
  /** A scan was started: the settings (with the last scan) have to be loaded again. */
  readonly scanned = output();
  readonly navChange = output<Partial<SourcesNav>>();
  /** An entry from a document was picked. */
  readonly entrySelect = output<string>();
  /** The maintenance changed something (the flag counts elsewhere reload). */
  readonly maintenanceChanged = output();

  protected readonly t = t;
  protected readonly scanning = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly catalog = signal<KnowledgeSourceListResponse | undefined>(undefined);
  protected readonly loadError = signal<string | null>(null);
  protected readonly dialog = signal<"create" | "edit" | null>(null);
  /** Counts up on every report of changed sources; open views reload when it changes. */
  protected readonly tick = signal(0);
  private readonly fresh = signal<{ readonly sourceId: string; readonly token: string } | null>(null);
  private readonly maintenance = viewChild(KnowledgeMaintenance);

  protected readonly sources = computed<readonly ConnectorSource[]>(() => this.catalog()?.sources ?? []);
  protected readonly selected = computed(() => this.sources().find((source) => source.id === this.nav().source));

  ngOnInit(): void {
    this.reload();
    this.stream.events
      .pipe(
        filter((event) => event.type === "knowledgeSourcesChanged" && event.projectId === this.projectId()),
        debounceTime(RELOAD_DEBOUNCE_MS),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.reload();
        this.tick.update((value) => value + 1);
        this.maintenance()?.load();
      });
  }

  /** Loads the sources with the connector catalogue, the hosts and the agents. */
  protected reload(): void {
    this.connectors
      .listSources(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.catalog.set(response);
          this.loadError.set(null);
        },
        error: (failure: unknown) => {
          this.loadError.set(apiErrorMessage(failure, t("knowledge.connectors.loadFailed")));
        },
      });
  }

  protected icon(source: ConnectorSource): string {
    return connectorIcon(source.connectorId);
  }

  protected status(source: ConnectorSource) {
    return sourceStatus(source);
  }

  protected lastSyncText(source: ConnectorSource): string {
    const run = source.lastSync;
    if (run === null) {
      return t("knowledge.connectors.neverSynced");
    }
    const when = formatDateTime(run.finishedAt ?? run.startedAt ?? run.createdAt, { dateStyle: "medium", timeStyle: "short" });
    if (run.status === "failed") {
      return t("knowledge.connectors.lastSyncFailed", { date: when });
    }
    return run.status === "succeeded" ? t("knowledge.connectors.lastSync", { date: when, summary: runSummary(run) }) : t("knowledge.connectors.lastSyncOther", { date: when });
  }

  protected nextText(source: ConnectorSource): string {
    if (!source.enabled) {
      return t("knowledge.connectors.status.disabled");
    }
    if (source.nextSyncAt === null) {
      return source.webhookEnabled ? t("knowledge.connectors.nextWebhook") : t("knowledge.connectors.nextManual");
    }
    return t("knowledge.connectors.nextSync", { when: nextRunText(source.nextSyncAt, Date.now()) });
  }

  protected freshTokenFor(sourceId: string): string | null {
    const fresh = this.fresh();
    return fresh !== null && fresh.sourceId === sourceId ? fresh.token : null;
  }

  protected onSaved(saved: KnowledgeSourceSaved): void {
    const created = this.dialog() === "create";
    this.dialog.set(null);
    this.fresh.set(saved.webhookToken === null ? null : { sourceId: saved.source.id, token: saved.webhookToken });
    this.reload();
    this.tick.update((value) => value + 1);
    if (created) {
      this.toasts.show(t("knowledge.connectors.added", { name: saved.source.name }));
      this.navChange.emit({ source: saved.source.id });
    }
  }

  protected onDeleted(): void {
    this.navChange.emit({ source: null, doc: null });
    this.reload();
  }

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
        error: (failure: unknown) => {
          this.scanning.set(false);
          this.error.set(apiErrorMessage(failure, t("knowledge.sources.scanFailed")));
        },
      });
  }
}
