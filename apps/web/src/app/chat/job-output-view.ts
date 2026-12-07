import { afterRenderEffect, ChangeDetectionStrategy, Component, effect, ElementRef, input, untracked, viewChild, inject, signal } from "@angular/core";
import { JobOutputStore, splitToolText } from "./job-output";

/** Abstand zum Ende in Pixeln, ab dem die Ausgabe als „mitlaufend“ gilt. */
const FOLLOW_THRESHOLD_PX = 16;

/**
 * Live-Ausgabe eines Jobs (FR-JOB-06): Text normal, Werkzeugaufrufe gedämpft mit Werkzeugname, Status klein, Fehler
 * rot. Die Ansicht läuft mit, solange der Benutzer unten ist; scrollt er nach oben, bleibt sie stehen.
 */
@Component({
  selector: "orca-job-output",
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [JobOutputStore],
  template: `
    <section class="output" aria-labelledby="output-heading">
      <header class="output-header">
        <h4 id="output-heading">Ausgabe</h4>
        @if (!following()) {
          <button type="button" class="btn btn-sm" (click)="jumpToEnd()" data-testid="output-jump">Zum Ende</button>
        }
      </header>
      @if (store.error(); as message) {
        <p class="field-error" role="alert" data-testid="output-error">{{ message }}</p>
      }
      <div class="lines" #scroller (scroll)="onScroll()" data-testid="job-output" tabindex="0" role="log" aria-label="Live-Ausgabe">
        @if (store.entries().length === 0 && !store.loading()) {
          <p class="empty" data-testid="output-empty">Noch keine Ausgabe.</p>
        }
        @for (entry of store.entries(); track entry.seq) {
          @for (chunk of entry.chunks; track $index) {
            <div class="line" [attr.data-kind]="chunk.kind" data-testid="output-line">
              @if (chunk.kind === "tool") {
                <span class="tool-name">› {{ tool(chunk.text).name }}</span>
                <span>{{ tool(chunk.text).args }}</span>
              } @else {
                <span>{{ chunk.text }}</span>
              }
            </div>
          }
        }
      </div>
    </section>
  `,
  styles: `
    .output {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .output-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .lines {
      max-block-size: 22rem;
      min-block-size: 6rem;
      overflow: auto;
      padding: calc(var(--spacing) * 3.5);
      border-radius: var(--card-radius);
      background: var(--terminal-bg);
      color: var(--terminal-fg);
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      line-height: 1.6;
    }
    .line {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .line[data-kind="tool"] {
      color: var(--terminal-muted);
    }
    .line[data-kind="status"] {
      color: var(--terminal-accent);
    }
    .line[data-kind="error"] {
      color: var(--terminal-error);
    }
    .tool-name {
      font-weight: 600;
      margin-inline-end: calc(var(--spacing) * 2);
    }
    .empty {
      color: var(--terminal-muted);
    }
  `,
})
export class JobOutputView {
  protected readonly store = inject(JobOutputStore);
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly jobId = input.required<string>();

  /** Ob die Ansicht mitläuft (Benutzer ist unten). */
  protected readonly following = signal(true);
  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>("scroller");

  constructor() {
    // Neuer Job oder neue Verbindung: Ausgabe von vorn laden.
    effect(() => {
      const workspaceId = this.workspaceId();
      const projectId = this.projectId();
      const jobId = this.jobId();
      untracked(() => {
        this.store.start(workspaceId, projectId, jobId);
        this.following.set(true);
      });
    });
    // Nach dem Rendern ans Ende springen, solange der Benutzer unten ist.
    afterRenderEffect(() => {
      this.store.entries();
      if (this.following()) {
        const element = this.scroller().nativeElement;
        element.scrollTop = element.scrollHeight;
      }
    });
  }

  protected tool(text: string): { readonly name: string; readonly args: string } {
    return splitToolText(text);
  }

  protected onScroll(): void {
    const element = this.scroller().nativeElement;
    this.following.set(element.scrollHeight - element.scrollTop - element.clientHeight < FOLLOW_THRESHOLD_PX);
  }

  protected jumpToEnd(): void {
    this.following.set(true);
  }
}
