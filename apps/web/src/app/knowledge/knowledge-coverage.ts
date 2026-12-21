import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { KnowledgeCoverage as KnowledgeCoverageData, KnowledgeCoverageState } from "@orca/protocol";
import { debounceTime, filter } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";
import { Pill, type PillVariant } from "../ui/pill";
import { KnowledgeApi } from "./knowledge-api";
import { statusLabel } from "./knowledge-labels";

const VARIANT: Readonly<Record<KnowledgeCoverageState, PillVariant>> = { open: "warning", implemented: "info", tested: "success" };

/** "Coverage": every requirement of the project as open, implemented or tested, with the linked jobs, pull requests and tests. */
@Component({
  selector: "orca-knowledge-coverage",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Pill],
  template: `
    <div class="head">
      <h2>{{ t("knowledge.coverage.heading") }}</h2>
      <p class="hint">{{ t("knowledge.coverage.description") }}</p>
    </div>
    @if (error(); as message) {
      <p class="field-error" role="alert">{{ message }}</p>
    } @else if (data(); as coverage) {
      <p class="summary" data-testid="coverage-summary">{{ t("knowledge.coverage.summary", coverage.counts) }}</p>
      @if (coverage.items.length === 0) {
        <p class="hint card card--dashed" data-testid="coverage-empty">{{ t("knowledge.coverage.empty") }}</p>
      } @else {
        <ul class="rows" data-testid="coverage-list">
          @for (item of coverage.items; track item.entryId) {
            <li>
              <button type="button" class="row" (click)="entrySelect.emit(item.entryId)" data-testid="coverage-row">
                <orca-pill [variant]="variant(item.state)">{{ stateLabel(item.state) }}</orca-pill>
                <span class="row-title">{{ item.title }}</span>
                @if (item.status !== "approved") {
                  <orca-pill>{{ statusLabel(item.status) }}</orca-pill>
                }
                <span class="hint links">{{ t("knowledge.coverage.links", { jobs: item.jobs, pullRequests: item.pullRequests, tests: item.tests }) }}</span>
              </button>
            </li>
          }
        </ul>
      }
    } @else {
      <p class="hint" role="status">{{ t("knowledge.coverage.loading") }}</p>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 4);
      align-content: start;
    }
    .summary {
      font-weight: 600;
      margin: 0;
    }
    .rows {
      display: grid;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      inline-size: 100%;
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      color: var(--card-foreground);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .row:hover {
      border-color: var(--input);
    }
    .row-title {
      flex: 1 1 14rem;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .links {
      white-space: nowrap;
    }
  `,
})
export class KnowledgeCoverage implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly stream = inject(ProjectStream);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly entrySelect = output<string>();

  protected readonly t = t;
  protected readonly statusLabel = statusLabel;
  protected readonly data = signal<KnowledgeCoverageData | undefined>(undefined);
  protected readonly error = signal<string | null>(null);

  ngOnInit(): void {
    this.load();
    this.stream.events
      .pipe(
        filter((event) => event.type === "knowledgeChanged" && event.projectId === this.projectId()),
        debounceTime(400),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(() => {
        this.load();
      });
  }

  private load(): void {
    this.api
      .coverage(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (coverage) => {
          this.data.set(coverage);
          this.error.set(null);
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("knowledge.coverage.loadFailed")));
        },
      });
  }

  protected stateLabel(state: KnowledgeCoverageState): string {
    return t(`knowledge.coverage.states.${state}`);
  }

  protected variant(state: KnowledgeCoverageState): PillVariant {
    return VARIANT[state];
  }
}
