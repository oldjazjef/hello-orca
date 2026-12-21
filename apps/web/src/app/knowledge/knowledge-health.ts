import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { KnowledgeHealth, KnowledgeHealthComponent } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { formatDate, t } from "../i18n/i18n";
import { Pill, type PillVariant } from "../ui/pill";
import { type KnowledgeBase, KnowledgeApi } from "./knowledge-api";

const WIDTH = 560;
const HEIGHT = 140;
const PAD = { top: 10, right: 12, bottom: 10, left: 30 };

interface Point {
  readonly day: string;
  readonly score: number;
  readonly x: number;
  readonly y: number;
}

/** Places the daily scores on a time axis; the value axis is always 0–100, so changes are not exaggerated. */
export function sparklinePoints(history: KnowledgeHealth["history"]): readonly Point[] {
  const scored = history.flatMap((item) => (item.score === null ? [] : [{ day: item.day, score: item.score }]));
  const times = scored.map((item) => Date.parse(`${item.day}T00:00:00Z`));
  const first = Math.min(...times);
  const span = Math.max(...times) - first;
  const width = WIDTH - PAD.left - PAD.right;
  const height = HEIGHT - PAD.top - PAD.bottom;
  return scored.map((item, index) => ({
    day: item.day,
    score: item.score,
    x: PAD.left + (span === 0 ? width : (((times[index] ?? first) - first) / span) * width),
    y: PAD.top + (1 - item.score / 100) * height,
  }));
}

export function healthVerdict(score: number): "good" | "fair" | "poor" {
  return score >= 80 ? "good" : score >= 50 ? "fair" : "poor";
}

const VERDICT_VARIANT: Record<ReturnType<typeof healthVerdict>, PillVariant> = { good: "success", fair: "warning", poor: "danger" };

/** The health score of a project or workspace: the number, its parts and the daily history. */
@Component({
  selector: "orca-knowledge-health",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Pill],
  template: `
    @if (loadError(); as message) {
      <p class="field-error" role="alert">{{ message }}</p>
    } @else if (health(); as data) {
      @if (data.score === null) {
        <p class="hint card card--dashed" data-testid="knowledge-health-empty">{{ t("external.health.empty") }}</p>
      } @else {
        <div class="grid" data-testid="knowledge-health">
          <section class="card summary">
            <h2>{{ t("external.health.heading") }}</h2>
            <p class="figure">
              <strong data-testid="knowledge-health-score">{{ data.score }}</strong>
              <span class="hint">{{ t("external.health.outOf") }}</span>
              <orca-pill [variant]="variant(data.score)">{{ verdict(data.score) }}</orca-pill>
            </p>
            @if (points().length > 1) {
              <p class="hint">{{ t("external.health.history", { days: days() }) }}</p>
              <svg
                class="spark"
                [attr.viewBox]="viewBox"
                role="img"
                tabindex="0"
                [attr.aria-label]="t('external.health.historyLabel', { score: data.score })"
                (pointermove)="hover($event)"
                (pointerleave)="active.set(null)"
                (keydown)="step($event)"
                (blur)="active.set(null)"
                data-testid="knowledge-health-spark"
              >
                @for (tick of ticks; track tick.value) {
                  <line class="grid-line" [attr.x1]="left" [attr.x2]="right" [attr.y1]="tick.y" [attr.y2]="tick.y" />
                  <text class="tick" [attr.x]="left - 6" [attr.y]="tick.y + 3.5" text-anchor="end">{{ tick.value }}</text>
                }
                <polyline class="line" [attr.points]="line()" />
                @if (shownPoint(); as point) {
                  @if (active() !== null) {
                    <line class="cross" [attr.x1]="point.x" [attr.x2]="point.x" [attr.y1]="top" [attr.y2]="bottom" />
                  }
                  <circle class="dot" [attr.cx]="point.x" [attr.cy]="point.y" r="4.5" />
                }
              </svg>
              @if (shownPoint(); as point) {
                <p class="readout" aria-live="polite">{{ t("external.health.point", { date: date(point.day), score: point.score }) }}</p>
              }
              <details>
                <summary>{{ t("external.health.table") }}</summary>
                <div class="table-wrap scroll">
                  <table>
                    <thead>
                      <tr><th>{{ t("external.health.day") }}</th><th>{{ t("external.health.score") }}</th></tr>
                    </thead>
                    <tbody>
                      @for (point of newestFirst(); track point.day) {
                        <tr><td>{{ date(point.day) }}</td><td>{{ point.score }}</td></tr>
                      }
                    </tbody>
                  </table>
                </div>
              </details>
            } @else {
              <p class="hint">{{ t("external.health.historyEmpty") }}</p>
            }
          </section>
          <section class="card breakdown">
            <h2>{{ t("external.health.breakdown") }}</h2>
            <ul>
              @for (component of data.components; track component.name) {
                <li data-testid="knowledge-health-component">
                  <span class="part-head">
                    <span class="part-name">{{ partName(component) }}</span>
                    <span class="hint">{{ t("external.health.weight", { weight: component.weight }) }}</span>
                    <span class="part-value">{{ percent(component) }}</span>
                  </span>
                  <span class="meter" aria-hidden="true"><i [style.inline-size.%]="(component.value ?? 0) * 100"></i></span>
                  <span class="hint">{{ detail(component, data) }}</span>
                </li>
              }
            </ul>
            <p class="hint">{{ t("external.health.formula") }}</p>
          </section>
        </div>
      }
    } @else {
      <p class="hint" role="status">{{ t("external.health.loading") }}</p>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr));
      gap: calc(var(--spacing) * 4);
      align-items: start;
    }
    section {
      display: grid;
      gap: calc(var(--spacing) * 3);
      min-inline-size: 0;
    }
    h2 {
      margin: 0;
      font-size: var(--text-lg);
    }
    p {
      margin: 0;
    }
    .figure {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: calc(var(--spacing) * 2);
    }
    .figure strong {
      font-size: 3.5rem;
      line-height: 1;
    }
    .spark {
      display: block;
      inline-size: 100%;
      block-size: auto;
      touch-action: none;
    }
    .grid-line {
      stroke: var(--border);
      stroke-width: 1;
    }
    .tick {
      fill: var(--muted-foreground);
      font-size: 11px;
    }
    .line {
      fill: none;
      stroke: var(--primary);
      stroke-width: 2;
      stroke-linejoin: round;
      stroke-linecap: round;
    }
    .cross {
      stroke: var(--muted-foreground);
      stroke-width: 1;
    }
    .dot {
      fill: var(--primary);
      stroke: var(--card);
      stroke-width: 2;
    }
    .readout {
      font-size: var(--text-sm);
      font-variant-numeric: tabular-nums;
    }
    summary {
      cursor: pointer;
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    .scroll {
      max-block-size: 14rem;
      overflow-y: auto;
    }
    ul {
      display: grid;
      gap: calc(var(--spacing) * 3);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    li {
      display: grid;
      gap: calc(var(--spacing) * 1);
    }
    .part-head {
      display: flex;
      align-items: baseline;
      gap: calc(var(--spacing) * 2);
    }
    .part-name {
      font-weight: 600;
    }
    .part-value {
      margin-inline-start: auto;
      font-variant-numeric: tabular-nums;
    }
    .meter {
      display: block;
      block-size: 0.5rem;
      overflow: hidden;
      border-radius: var(--pill-radius);
      background: var(--track);
    }
    .meter i {
      display: block;
      block-size: 100%;
      border-radius: var(--pill-radius);
      background: var(--primary);
    }
  `,
})
export class KnowledgeHealthView implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly base = input.required<KnowledgeBase>();

  protected readonly t = t;
  protected readonly viewBox = `0 0 ${String(WIDTH)} ${String(HEIGHT)}`;
  protected readonly left = PAD.left;
  protected readonly right = WIDTH - PAD.right;
  protected readonly top = PAD.top;
  protected readonly bottom = HEIGHT - PAD.bottom;
  protected readonly ticks = [0, 50, 100].map((value) => ({ value, y: PAD.top + (1 - value / 100) * (HEIGHT - PAD.top - PAD.bottom) }));
  protected readonly health = signal<KnowledgeHealth | undefined>(undefined);
  protected readonly loadError = signal<string | null>(null);
  /** Index of the hovered or focused day; `null` shows the latest. */
  protected readonly active = signal<number | null>(null);

  protected readonly points = computed(() => sparklinePoints(this.health()?.history ?? []));
  protected readonly line = computed(() => this.points().map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" "));
  protected readonly shownPoint = computed(() => this.points()[this.active() ?? this.points().length - 1]);
  protected readonly newestFirst = computed(() => [...this.points()].reverse());
  protected readonly days = computed(() => {
    const points = this.points();
    const first = points[0];
    const last = points.at(-1);
    return first === undefined || last === undefined ? 0 : Math.round((Date.parse(last.day) - Date.parse(first.day)) / 86_400_000) + 1;
  });

  ngOnInit(): void {
    this.api
      .health(this.base())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (health) => {
          this.health.set(health);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("external.health.loadFailed")));
        },
      });
  }

  protected variant(score: number): PillVariant {
    return VERDICT_VARIANT[healthVerdict(score)];
  }

  protected verdict(score: number): string {
    return t(`external.health.${healthVerdict(score)}`);
  }

  protected partName(component: KnowledgeHealthComponent): string {
    return t(`external.health.components.${component.name}`);
  }

  protected percent(component: KnowledgeHealthComponent): string {
    return component.value === null ? t("external.health.notApplicable") : `${String(Math.round(component.value * 100))} %`;
  }

  protected detail(component: KnowledgeHealthComponent, health: KnowledgeHealth): string {
    const counts = health.counts;
    switch (component.name) {
      case "review":
        return t("external.health.details.review", { approved: counts.approved, proposed: counts.proposed });
      case "freshness":
        return t("external.health.details.freshness", { outdated: counts.outdated, entries: counts.entries });
      case "consistency":
        return t("external.health.details.consistency", { count: counts.contradictions });
      case "currency":
        return t("external.health.details.currency", { count: counts.stale });
      case "completeness":
        return t("external.health.details.completeness", { count: counts.gaps });
      case "coverage":
        return counts.requirements === 0 ? t("external.health.details.noRequirements") : t("external.health.details.coverage", { covered: counts.coveredRequirements, total: counts.requirements });
    }
  }

  protected date(day: string): string {
    return formatDate(`${day}T12:00:00`, { dateStyle: "medium" });
  }

  protected hover(event: PointerEvent): void {
    const target = event.currentTarget;
    if (!(target instanceof Element)) {
      return;
    }
    const box = target.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * WIDTH;
    let best = 0;
    for (const [index, point] of this.points().entries()) {
      if (Math.abs(point.x - x) < Math.abs((this.points()[best]?.x ?? 0) - x)) {
        best = index;
      }
    }
    this.active.set(best);
  }

  protected step(event: KeyboardEvent): void {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    event.preventDefault();
    const last = this.points().length - 1;
    const next = (this.active() ?? last) + (event.key === "ArrowLeft" ? -1 : 1);
    this.active.set(Math.min(last, Math.max(0, next)));
  }
}
