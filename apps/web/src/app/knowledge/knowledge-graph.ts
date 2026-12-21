import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, type OnInit, output, signal, untracked, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { KnowledgeKind, type KnowledgeGraphResponse, type KnowledgeScopeFilter, KnowledgeStatus } from "@orca/protocol";
import { debounceTime, filter, Subject } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { formatDate, t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";
import { ThemeService } from "../ui/theme";
import { type KnowledgeBase, KnowledgeApi, type KnowledgeGraphFilters } from "./knowledge-api";
import { clusterColor, KIND_COLORS, titleOf, windowOf } from "./knowledge-graph-model";
import { kindLabel, scopeFilterLabel, statusLabel } from "./knowledge-labels";
import { type GraphLibraries, type GraphScene, buildScene, loadGraphLibraries } from "./knowledge-graph-scene";

const RELOAD_DEBOUNCE_MS = 400;
const WINDOW_DEBOUNCE_MS = 350;
const SLIDER_STEPS = 1000;
const SCOPE_FILTERS: readonly KnowledgeScopeFilter[] = ["all", "own", "shared", "workspace", "instance"];

/** One row of a list in the metrics panel: a node to focus and what is wrong with it. */
export interface MetricRow {
  readonly entryId: string;
  readonly title: string;
  readonly detail: string;
}

/**
 * The graph of a knowledge base: every entry is a node (colour = kind, size = number of relations, hollow = proposed,
 * faded = stale or outdated), every relation an edge (red = contradiction), clusters are shaded areas. Filters, a time
 * slider over the creation date, a legend and a panel with the metrics (density, gaps, contradictions, stale entries,
 * bridges between projects) whose rows focus the node. A click on a node opens the entry like in the list.
 */
@Component({
  selector: "orca-knowledge-graph",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="filters" role="search">
      <select [attr.aria-label]="t('knowledge.list.kindLabel')" (change)="onKind($event)" data-testid="graph-filter-kind">
        <option value="" [selected]="kind() === ''">{{ t("knowledge.list.allKinds") }}</option>
        @for (option of kinds; track option) {
          <option [value]="option" [selected]="kind() === option">{{ kindLabel(option) }}</option>
        }
      </select>
      <select [attr.aria-label]="t('knowledge.list.statusLabel')" (change)="onStatus($event)" data-testid="graph-filter-status">
        <option value="" [selected]="status() === ''">{{ t("knowledge.graph.defaultStatuses") }}</option>
        @for (option of statuses; track option) {
          <option [value]="option" [selected]="status() === option">{{ statusLabel(option) }}</option>
        }
      </select>
      @if (base().kind === "project") {
        <select [attr.aria-label]="t('knowledge.list.scopeLabel')" (change)="onScope($event)" data-testid="graph-filter-scope">
          @for (option of scopes; track option) {
            <option [value]="option" [selected]="scope() === option">{{ scopeFilterLabel(option) }}</option>
          }
        </select>
      }
      <span class="spacer"></span>
      <span class="hint" data-testid="graph-count">{{ t("knowledge.graph.counts", { nodes: data()?.metrics?.nodeCount ?? 0, edges: data()?.metrics?.edgeCount ?? 0 }) }}</span>
    </div>

    @if (loadError(); as message) {
      <p class="field-error" role="alert">{{ message }}</p>
    }
    @if (data()?.truncated) {
      <p class="hint card card--dashed" data-testid="graph-truncated">{{ t("knowledge.graph.truncated", { shown: data()?.nodes?.length ?? 0, total: data()?.total ?? 0 }) }}</p>
    }

    <div class="stage">
      <div class="canvas-card">
        <div #canvasWrap class="canvas-wrap" [attr.aria-label]="t('knowledge.graph.canvasLabel')" role="img" data-testid="graph-canvas">
          <canvas #hulls class="layer layer--under" aria-hidden="true"></canvas>
          <div #sigmaHost class="sigma-host"></div>
          <canvas #marks class="layer layer--over" aria-hidden="true"></canvas>
        </div>
        @if (data() && data()?.nodes?.length === 0) {
          <p class="empty hint" data-testid="graph-empty">{{ filtered() ? t("knowledge.list.emptyFiltered") : t("knowledge.graph.empty") }}</p>
        } @else if (!data() && loadError() === null) {
          <p class="empty hint" role="status">{{ t("knowledge.graph.loading") }}</p>
        }
        @if (renderError(); as message) {
          <p class="empty hint" data-testid="graph-render-error">{{ message }}</p>
        }
        <ul class="legend" [attr.aria-label]="t('knowledge.graph.legend')" data-testid="graph-legend">
          @for (item of legendKinds; track item) {
            <li><span class="dot" [style.background]="colors[item]"></span>{{ kindLabel(item) }}</li>
          }
          <li><span class="dot dot--hollow"></span>{{ t("knowledge.graph.legendProposed") }}</li>
          <li><span class="dot dot--faded"></span>{{ t("knowledge.graph.legendFaded") }}</li>
          <li><span class="line"></span>{{ t("knowledge.graph.legendContradiction") }}</li>
          <li><span class="area"></span>{{ t("knowledge.graph.legendCluster") }}</li>
        </ul>
      </div>

      <aside class="metrics" [attr.aria-label]="t('knowledge.graph.metrics')" data-testid="graph-metrics">
        @if (data(); as graph) {
          <section class="block">
            <h3>{{ t("knowledge.graph.metrics") }}</h3>
            <p class="figure" data-testid="graph-density">
              <strong>{{ percent(graph.metrics.density) }}</strong>
              <span class="hint">{{ t("knowledge.graph.density") }}</span>
            </p>
            <p class="hint small">{{ t("knowledge.graph.densityHint") }}</p>
            @if (graph.metrics.clusters.length > 0) {
              <ul class="clusters" [attr.aria-label]="t('knowledge.graph.clusters')">
                @for (cluster of graph.metrics.clusters; track cluster.id) {
                  <li data-testid="graph-cluster">
                    <span class="swatch" [style.background]="swatch(cluster.id)"></span>
                    <span class="cluster-name">{{ cluster.label === "" ? t("knowledge.graph.clusterUnnamed") : cluster.label }}</span>
                    <span class="hint">{{ cluster.size }}</span>
                    <span class="bar" [attr.title]="t('knowledge.graph.clusterDensity', { value: percent(cluster.density) })"><i [style.inline-size.%]="barWidth(cluster.density)" [style.background]="swatch(cluster.id)"></i></span>
                    <span class="value">{{ percent(cluster.density) }}</span>
                  </li>
                }
              </ul>
            }
          </section>

          @for (group of groups(); track group.id) {
            <section class="block">
              <h3>
                {{ group.title }}
                <span class="count" [class.count--alert]="group.rows.length > 0 && group.alert">{{ group.rows.length }}</span>
              </h3>
              <ul class="rows" [attr.data-testid]="'graph-' + group.id">
                @for (row of group.rows; track $index) {
                  <li>
                    <button type="button" class="row" [class.row--focus]="row.entryId === focused()" (click)="focusNode(row.entryId)" [attr.title]="t('knowledge.graph.focusHint')">
                      <span class="row-title">{{ row.title }}</span>
                      <span class="hint small">{{ row.detail }}</span>
                    </button>
                  </li>
                } @empty {
                  <li class="hint small">{{ t("knowledge.graph.none") }}</li>
                }
              </ul>
            </section>
          }
        } @else {
          <p class="hint">{{ t("knowledge.graph.loading") }}</p>
        }
      </aside>
    </div>

    @if (data()?.range; as range) {
      <div class="time" data-testid="graph-time">
        <span class="time-label">{{ t("knowledge.graph.timeLabel") }}</span>
        <span class="time-value" data-testid="graph-time-from">{{ dateOf(windowStart()) }}</span>
        <div class="slider" [attr.aria-label]="t('knowledge.graph.timeLabel')">
          <div class="track"><i [style.inset-inline-start.%]="low() / 10" [style.inline-size.%]="(high() - low()) / 10"></i></div>
          <input type="range" min="0" [max]="steps" [value]="low()" (input)="onLow($event)" [attr.aria-label]="t('knowledge.graph.timeFrom')" data-testid="graph-time-low" />
          <input type="range" min="0" [max]="steps" [value]="high()" (input)="onHigh($event)" [attr.aria-label]="t('knowledge.graph.timeTo')" data-testid="graph-time-high" />
        </div>
        <span class="time-value" data-testid="graph-time-to">{{ dateOf(windowEnd()) }}</span>
        @if (low() > 0 || high() < steps) {
          <button type="button" class="btn btn-ghost btn-sm" (click)="resetWindow()" data-testid="graph-time-reset">{{ t("knowledge.graph.timeAll") }}</button>
        }
      </div>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 3);
      min-inline-size: 0;
    }
    .filters {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .filters select {
      inline-size: auto;
    }
    .spacer {
      flex: 1;
    }
    .stage {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(15rem, 20rem);
      gap: calc(var(--spacing) * 4);
      align-items: start;
    }
    .canvas-card {
      position: relative;
      min-inline-size: 0;
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-xs);
      overflow: hidden;
    }
    .canvas-wrap {
      position: relative;
      block-size: min(34rem, calc(100dvh - 22rem));
      min-block-size: 22rem;
    }
    .sigma-host,
    .layer {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      block-size: 100%;
    }
    .layer {
      pointer-events: none;
    }
    .layer--under {
      z-index: 0;
    }
    .sigma-host {
      z-index: 1;
    }
    .layer--over {
      z-index: 2;
    }
    .empty {
      position: absolute;
      inset: 0;
      display: grid;
      place-items: center;
      margin: 0;
      padding: calc(var(--spacing) * 6);
      text-align: center;
      z-index: 3;
    }
    .legend {
      position: absolute;
      inset-block-end: calc(var(--spacing) * 3);
      inset-inline-start: calc(var(--spacing) * 3);
      z-index: 3;
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 1) calc(var(--spacing) * 3);
      max-inline-size: calc(100% - var(--spacing) * 6);
      margin: 0;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2.5);
      list-style: none;
      border: var(--border-width) solid var(--border);
      border-radius: var(--radius);
      background: color-mix(in oklch, var(--card) 88%, transparent);
      font-size: var(--text-xs);
      color: var(--muted-foreground);
    }
    .legend li {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 1.5);
    }
    .dot {
      inline-size: 0.7rem;
      block-size: 0.7rem;
      border-radius: 50%;
      flex: none;
    }
    .dot--hollow {
      border: 2px dashed var(--muted-foreground);
      background: transparent;
    }
    .dot--faded {
      background: var(--muted-foreground);
      opacity: 0.38;
    }
    .line {
      inline-size: 1rem;
      block-size: 3px;
      border-radius: 2px;
      background: #ef4444;
    }
    .area {
      inline-size: 1rem;
      block-size: 0.7rem;
      border-radius: 0.35rem;
      background: color-mix(in oklch, var(--primary) 25%, transparent);
      border: var(--border-width) solid color-mix(in oklch, var(--primary) 55%, transparent);
    }
    .metrics {
      display: grid;
      gap: calc(var(--spacing) * 4);
      padding: calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-xs);
      max-block-size: min(34rem, calc(100dvh - 22rem));
      min-block-size: 22rem;
      overflow-y: auto;
    }
    .block {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .block h3 {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      font-size: var(--text-sm);
      font-weight: 600;
    }
    .count {
      padding: 0 calc(var(--spacing) * 1.5);
      border-radius: 999px;
      background: var(--muted);
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      font-weight: 600;
    }
    .count--alert {
      background: color-mix(in oklch, #ef4444 18%, transparent);
      color: #ef4444;
    }
    .figure {
      display: flex;
      align-items: baseline;
      gap: calc(var(--spacing) * 2);
      margin: 0;
    }
    .figure strong {
      font-size: var(--text-2xl);
    }
    .small {
      font-size: var(--text-xs);
    }
    .clusters,
    .rows {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .clusters li {
      display: grid;
      grid-template-columns: 0.7rem minmax(0, 1fr) auto 3.5rem auto;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      font-size: var(--text-sm);
    }
    .swatch {
      inline-size: 0.7rem;
      block-size: 0.7rem;
      border-radius: 3px;
    }
    .cluster-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .bar {
      block-size: 0.4rem;
      border-radius: 999px;
      background: var(--muted);
      overflow: hidden;
    }
    .bar i {
      display: block;
      block-size: 100%;
      min-inline-size: 2px;
    }
    .value {
      min-inline-size: 2.5rem;
      text-align: end;
      font-variant-numeric: tabular-nums;
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .row {
      display: grid;
      gap: 0;
      inline-size: 100%;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2);
      border: var(--border-width) solid transparent;
      border-radius: var(--radius);
      background: var(--muted);
      color: inherit;
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .row:hover,
    .row--focus {
      border-color: var(--primary);
    }
    .row-title {
      font-size: var(--text-sm);
      overflow-wrap: anywhere;
    }
    .time {
      display: grid;
      grid-template-columns: auto auto minmax(8rem, 1fr) auto auto;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
    }
    .time-label {
      font-size: var(--text-sm);
      font-weight: 600;
    }
    .time-value {
      font-variant-numeric: tabular-nums;
      font-size: var(--text-sm);
      color: var(--muted-foreground);
    }
    .slider {
      position: relative;
      block-size: 1.5rem;
    }
    .track {
      position: absolute;
      inset-inline: 0;
      inset-block-start: 50%;
      block-size: 0.35rem;
      transform: translateY(-50%);
      border-radius: 999px;
      background: var(--muted);
    }
    .track i {
      position: absolute;
      inset-block: 0;
      border-radius: 999px;
      background: var(--primary);
    }
    .slider input {
      position: absolute;
      inset: 0;
      inline-size: 100%;
      margin: 0;
      padding: 0;
      background: none;
      border: 0;
      appearance: none;
      pointer-events: none;
    }
    .slider input::-webkit-slider-runnable-track {
      background: none;
    }
    .slider input::-moz-range-track {
      background: none;
    }
    .slider input::-webkit-slider-thumb {
      appearance: none;
      pointer-events: auto;
      inline-size: 1rem;
      block-size: 1rem;
      border-radius: 50%;
      border: 2px solid var(--primary);
      background: var(--background);
      cursor: grab;
    }
    .slider input::-moz-range-thumb {
      pointer-events: auto;
      inline-size: 1rem;
      block-size: 1rem;
      border-radius: 50%;
      border: 2px solid var(--primary);
      background: var(--background);
      cursor: grab;
    }
    @media (max-width: 64rem) {
      .stage {
        grid-template-columns: minmax(0, 1fr);
      }
      .metrics {
        max-block-size: none;
        min-block-size: 0;
      }
      .time {
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      }
      .slider {
        grid-column: 1 / -1;
        order: 5;
      }
    }
  `,
})
export class KnowledgeGraph implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);
  private readonly theme = inject(ThemeService);

  readonly base = input.required<KnowledgeBase>();
  readonly selectedId = input<string | null>(null);
  readonly entrySelect = output<string | null>();

  protected readonly t = t;
  protected readonly kindLabel = kindLabel;
  protected readonly statusLabel = statusLabel;
  protected readonly scopeFilterLabel = scopeFilterLabel;
  protected readonly kinds = KnowledgeKind.options;
  protected readonly statuses = KnowledgeStatus.options;
  protected readonly scopes = SCOPE_FILTERS;
  protected readonly legendKinds = KnowledgeKind.options;
  protected readonly colors = KIND_COLORS;
  protected readonly steps = SLIDER_STEPS;

  protected readonly kind = signal<KnowledgeKind | "">("");
  protected readonly status = signal<KnowledgeStatus | "">("");
  protected readonly scope = signal<KnowledgeScopeFilter>("all");
  protected readonly low = signal(0);
  protected readonly high = signal(SLIDER_STEPS);
  protected readonly data = signal<KnowledgeGraphResponse | undefined>(undefined);
  protected readonly loadError = signal<string | null>(null);
  protected readonly renderError = signal<string | null>(null);
  protected readonly focused = signal<string | null>(null);

  private readonly canvasWrap = viewChild.required<ElementRef<HTMLDivElement>>("canvasWrap");
  private readonly sigmaHost = viewChild.required<ElementRef<HTMLDivElement>>("sigmaHost");
  private readonly hulls = viewChild.required<ElementRef<HTMLCanvasElement>>("hulls");
  private readonly marks = viewChild.required<ElementRef<HTMLCanvasElement>>("marks");
  private readonly reloads = new Subject<void>();
  private readonly windowChanges = new Subject<void>();
  private libraries: Promise<GraphLibraries> | undefined;
  private scene: GraphScene | undefined;
  /** The last range of the time slider; it stays while the window narrows the data. */
  private readonly range = signal<{ from: string; to: string } | null>(null);

  protected readonly filtered = computed(() => this.kind() !== "" || this.status() !== "" || this.scope() !== "all" || this.low() > 0 || this.high() < SLIDER_STEPS);
  protected readonly windowStart = computed(() => this.edgeOfWindow(this.low()));
  protected readonly windowEnd = computed(() => this.edgeOfWindow(this.high()));

  /** The lists of the metrics panel. */
  protected readonly groups = computed(() => {
    const graph = this.data();
    if (graph === undefined) {
      return [];
    }
    const titles = titleOf(graph.nodes);
    const title = (id: string): string => titles.get(id) ?? id;
    const gaps: MetricRow[] = graph.metrics.gaps.map((gap) => ({ entryId: gap.entryId, title: title(gap.entryId), detail: t(`knowledge.graph.gaps.${gap.reason}`) }));
    const contradictions: MetricRow[] = graph.metrics.contradictions.map((pair) => ({ entryId: pair.fromId, title: title(pair.fromId), detail: t("knowledge.graph.contradicts", { title: title(pair.toId) }) }));
    const stale: MetricRow[] = graph.metrics.stale.map((item) => ({ entryId: item.entryId, title: title(item.entryId), detail: t("knowledge.graph.staleDays", { days: item.days }) }));
    const names = new Map(graph.projects.map((project) => [project.id, project.name]));
    const bridges: MetricRow[] = graph.metrics.bridges.map((bridge) => ({
      entryId: bridge.entryId,
      title: title(bridge.entryId),
      detail: t(bridge.reason === "concept_in_projects" ? "knowledge.graph.bridgeConcept" : "knowledge.graph.bridgeSimilar", { projects: bridge.projectIds.map((id) => names.get(id) ?? "?").join(", ") }),
    }));
    return [
      { id: "gaps", title: t("knowledge.graph.gapsHeading"), rows: gaps, alert: true },
      { id: "contradictions", title: t("knowledge.graph.contradictionsHeading"), rows: contradictions, alert: true },
      { id: "stale", title: t("knowledge.graph.staleHeading"), rows: stale, alert: false },
      { id: "bridges", title: t("knowledge.graph.bridgesHeading"), rows: bridges, alert: false },
    ];
  });

  constructor() {
    // Redraw when the data, the theme, the selection or the focus change.
    effect(() => {
      const graph = this.data();
      const dark = this.theme.dark();
      untracked(() => {
        void this.draw(graph, dark);
      });
    });
    effect(() => {
      const selected = this.selectedId();
      const focused = this.focused();
      untracked(() => {
        this.scene?.setHighlight(selected, focused);
      });
    });
    this.destroyRef.onDestroy(() => {
      this.scene?.kill();
      this.scene = undefined;
    });
  }

  ngOnInit(): void {
    this.reloads.pipe(debounceTime(RELOAD_DEBOUNCE_MS), takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.load();
    });
    this.windowChanges.pipe(debounceTime(WINDOW_DEBOUNCE_MS), takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.load();
    });
    this.stream.events
      .pipe(
        filter((event) => event.type === "knowledgeChanged" && (this.base().kind !== "project" || event.projectId === this.projectIdOf(this.base()))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.reloads.next();
      });
    this.load();
  }

  private projectIdOf(base: KnowledgeBase): string | null {
    return base.kind === "project" ? base.projectId : null;
  }

  private filters(): KnowledgeGraphFilters {
    const range = this.range();
    const window = range === null ? {} : windowOf(range, this.low() / SLIDER_STEPS, this.high() / SLIDER_STEPS);
    const kind = this.kind();
    const status = this.status();
    return { ...(kind === "" ? {} : { kind }), ...(status === "" ? {} : { status }), scope: this.scope(), ...window };
  }

  private load(): void {
    this.api
      .graph(this.base(), this.filters())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.range.set(response.range);
          this.data.set(response);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("knowledge.graph.loadFailed")));
        },
      });
  }

  private edgeOfWindow(position: number): string {
    const range = this.range();
    if (range === null) {
      return "";
    }
    const from = Date.parse(range.from);
    const to = Date.parse(range.to);
    return new Date(from + (position / SLIDER_STEPS) * (to - from)).toISOString();
  }

  protected dateOf(iso: string): string {
    return iso === "" ? "" : formatDate(iso, { dateStyle: "medium" });
  }

  protected percent(value: number): string {
    return `${String(Math.round(value * 100))} %`;
  }

  protected barWidth(value: number): number {
    return Math.max(2, Math.min(100, Math.round(value * 100)));
  }

  protected swatch(clusterId: number): string {
    return clusterColor(clusterId);
  }

  protected onKind(event: Event): void {
    const parsed = KnowledgeKind.safeParse(selectValue(event));
    this.kind.set(parsed.success ? parsed.data : "");
    this.load();
  }

  protected onStatus(event: Event): void {
    const parsed = KnowledgeStatus.safeParse(selectValue(event));
    this.status.set(parsed.success ? parsed.data : "");
    this.load();
  }

  protected onScope(event: Event): void {
    this.scope.set(SCOPE_FILTERS.find((candidate) => candidate === selectValue(event)) ?? "all");
    this.load();
  }

  protected onLow(event: Event): void {
    this.low.set(Math.min(sliderValue(event), this.high() - 10));
    this.windowChanges.next();
  }

  protected onHigh(event: Event): void {
    this.high.set(Math.max(sliderValue(event), this.low() + 10));
    this.windowChanges.next();
  }

  protected resetWindow(): void {
    this.low.set(0);
    this.high.set(SLIDER_STEPS);
    this.load();
  }

  /** Centres the node, highlights it and opens its entry. */
  protected focusNode(entryId: string): void {
    this.focused.set(entryId);
    this.scene?.focus(entryId);
    this.entrySelect.emit(entryId);
  }

  private libs(): Promise<GraphLibraries> {
    this.libraries ??= loadGraphLibraries();
    return this.libraries;
  }

  private async draw(graph: KnowledgeGraphResponse | undefined, dark: boolean): Promise<void> {
    if (graph === undefined) {
      return;
    }
    try {
      const libraries = await this.libs();
      this.scene?.kill();
      this.scene = undefined;
      if (graph.nodes.length === 0) {
        this.clearOverlays();
        this.renderError.set(null);
        return;
      }
      this.scene = buildScene(libraries, {
        graph,
        dark,
        host: this.sigmaHost().nativeElement,
        hulls: this.hulls().nativeElement,
        marks: this.marks().nativeElement,
        wrap: this.canvasWrap().nativeElement,
        selectedId: this.selectedId(),
        focusedId: this.focused(),
        onSelect: (id) => {
          this.focused.set(id);
          this.entrySelect.emit(id);
        },
      });
      this.renderError.set(null);
    } catch {
      // Without WebGL the lists of the metrics panel still work.
      this.renderError.set(t("knowledge.graph.noWebgl"));
    }
  }

  private clearOverlays(): void {
    for (const canvas of [this.hulls().nativeElement, this.marks().nativeElement]) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    }
    this.sigmaHost().nativeElement.replaceChildren();
  }
}

function selectValue(event: Event): string {
  const target = event.target;
  return target instanceof HTMLSelectElement ? target.value : "";
}

function sliderValue(event: Event): number {
  const target = event.target;
  return target instanceof HTMLInputElement ? Number(target.value) : 0;
}
