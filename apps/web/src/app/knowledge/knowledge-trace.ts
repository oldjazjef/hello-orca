import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, output, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { KnowledgeTrace as KnowledgeTraceData, KnowledgeTraceItem, KnowledgeTraceStage } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { KnowledgeApi } from "./knowledge-api";

/** The stage that is a knowledge entry (and opens it on click); the others are sources with a reference. */
const ENTRY_STAGES: readonly KnowledgeTraceStage[] = ["requirement", "decision"];

/**
 * The "Trace" strip of an entry: requirement → decisions → plans → jobs → pull requests → tests, each stage with its
 * items. Entries open in the panel, sources with a link open in a new tab. Stages without items are shown as "nothing
 * yet" so a gap in the chain is visible at a glance.
 */
@Component({
  selector: "orca-knowledge-trace",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="block" aria-labelledby="knowledge-trace-heading" data-testid="knowledge-trace">
      <h4 id="knowledge-trace-heading">{{ t("knowledge.trace.heading") }}</h4>
      <p class="hint small">{{ t("knowledge.trace.description") }}</p>
      @if (error(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      } @else if (trace(); as data) {
        <ol class="strip">
          @for (stage of data.stages; track stage.stage) {
            <li class="stage" [class.stage--empty]="stage.items.length === 0" [attr.data-testid]="'trace-' + stage.stage">
              <span class="stage-name">{{ stageLabel(stage.stage) }}</span>
              @for (item of stage.items; track $index) {
                @if (isEntry(item)) {
                  <button type="button" class="item item--link" (click)="openEntry.emit(item.entryId)" data-testid="trace-item">{{ item.label }}</button>
                } @else if (item.url; as href) {
                  <a class="item item--link" [href]="href" target="_blank" rel="noopener noreferrer" data-testid="trace-item">{{ itemText(item) }}</a>
                } @else {
                  <span class="item" data-testid="trace-item">{{ itemText(item) }}</span>
                }
              } @empty {
                <span class="none">{{ t("knowledge.trace.none") }}</span>
              }
            </li>
          }
        </ol>
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
    }
    .block {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    h4 {
      margin: 0;
    }
    .small {
      font-size: var(--text-xs);
    }
    .strip {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .stage {
      display: grid;
      gap: calc(var(--spacing) * 1);
      align-content: start;
      flex: 1 1 8rem;
      min-inline-size: 0;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 2.5);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
    }
    .stage--empty {
      border-style: dashed;
      background: transparent;
    }
    .stage-name {
      font-size: var(--text-xs);
      font-weight: 600;
      color: var(--muted-foreground);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .item {
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      font-size: var(--text-sm);
      text-align: start;
      overflow-wrap: anywhere;
    }
    .item--link {
      color: var(--primary);
      cursor: pointer;
      text-decoration: underline;
    }
    .none {
      font-size: var(--text-sm);
      color: var(--muted-foreground);
    }
  `,
})
export class KnowledgeTrace {
  private readonly api = inject(KnowledgeApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly entryId = input.required<string>();
  /** Changes whenever the entry changed, so the trace reloads with it. */
  readonly version = input<string>("");
  readonly openEntry = output<string>();

  protected readonly t = t;
  protected readonly trace = signal<KnowledgeTraceData | undefined>(undefined);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      const workspaceId = this.workspaceId();
      const projectId = this.projectId();
      const entryId = this.entryId();
      this.version();
      untracked(() => {
        this.load(workspaceId, projectId, entryId);
      });
    });
  }

  private load(workspaceId: string, projectId: string, entryId: string): void {
    this.api
      .trace(workspaceId, projectId, entryId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (trace) => {
          if (trace.entryId === this.entryId()) {
            this.trace.set(trace);
            this.error.set(null);
          }
        },
        error: (error: unknown) => {
          this.error.set(apiErrorMessage(error, t("knowledge.trace.loadFailed")));
        },
      });
  }

  protected stageLabel(stage: KnowledgeTraceStage): string {
    return t(`knowledge.trace.stages.${stage}`);
  }

  protected isEntry(item: KnowledgeTraceItem): boolean {
    return ENTRY_STAGES.includes(item.stage);
  }

  protected itemText(item: KnowledgeTraceItem): string {
    return item.ref !== null && !item.label.includes(item.ref) ? `${item.label} (${item.ref})` : item.label;
  }
}
