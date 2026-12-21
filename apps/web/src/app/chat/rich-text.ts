import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { t } from "../i18n/i18n";
import { codeTokens, estimatedLines, richBlocks } from "./markdown";
import { JOB_LINKS } from "./job-links";

export { inlineParts, richBlocks, type InlinePart, type RichBlock } from "./markdown";

/** A code block with language, simple highlighting and a copy button. */
@Component({
  selector: "orca-code-block",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="code-head">
      <span class="language">{{ language() || "Code" }}</span>
      <button type="button" class="copy" (click)="copy($event)" data-testid="code-copy">{{ copied() ? t("chat.richText.copied") : t("chat.richText.copy") }}</button>
    </div>
    <pre><code>@for (token of tokens(); track $index) {<span [class]="'t-' + token.kind">{{ token.text }}</span>}</code></pre>
  `,
  styles: `
    :host {
      display: block;
      min-inline-size: 0;
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius, 6px);
      background: var(--terminal-bg);
      color: var(--terminal-fg);
      overflow: hidden;
    }
    .code-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: calc(var(--spacing) * 1) calc(var(--spacing) * 3);
      border-block-end: var(--border-width) solid color-mix(in oklch, var(--terminal-fg) 12%, transparent);
      font-size: var(--text-xs);
      color: var(--terminal-muted);
    }
    .copy {
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    .copy:hover {
      color: var(--terminal-fg);
    }
    pre {
      margin: 0;
      padding: calc(var(--spacing) * 2.5) calc(var(--spacing) * 3);
      overflow-x: auto;
      white-space: pre;
      font-family: var(--font-mono, ui-monospace, monospace);
      font-size: 0.85em;
      line-height: 1.55;
    }
    .t-comment {
      color: var(--terminal-muted);
      font-style: italic;
    }
    .t-string {
      color: #9ece6a;
    }
    .t-keyword {
      color: #7dcfff;
      font-weight: 500;
    }
    .t-number {
      color: #ff9e64;
    }
    .t-added {
      color: #9ece6a;
    }
    .t-removed {
      color: var(--terminal-error, #f7768e);
    }
    .t-meta {
      color: #7dcfff;
    }
  `,
})
export class CodeBlock {
  protected readonly t = t;
  readonly text = input.required<string>();
  readonly language = input("");
  protected readonly tokens = computed(() => codeTokens(this.text(), this.language()));
  protected readonly copied = signal(false);

  protected copy(event: Event): void {
    event.stopPropagation();
    void navigator.clipboard.writeText(this.text()).then(() => {
      this.copied.set(true);
      setTimeout(() => {
        this.copied.set(false);
      }, 1500);
    });
  }
}

/**
 * Shows a text with Markdown (see `richBlocks`): paragraphs, headings, lists, quotes, tables, code blocks with
 * highlighting, **bold**, *italic*, `code`, links and @mentions. With `maxLines` a long text is shortened and a
 * "Show more" button expands it; with `expandable = false` it stays shortened (e.g. in a card that opens the thread).
 */
@Component({
  selector: "orca-rich-text",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, CodeBlock],
  template: `
    <!-- No whitespace between the parts, otherwise gaps appear around bold and code. -->
    <ng-template #inline let-parts
      >@for (part of parts; track $index) {@switch (part.style) {@case ("strong") {<strong>{{ part.text }}</strong>}@case ("em") {<em>{{ part.text }}</em>}@case ("code") {<code class="inline-code">{{ part.text }}</code>}@case ("link") {<a [href]="part.href" target="_blank" rel="noopener noreferrer" (click)="$event.stopPropagation()">{{ part.text }}</a>}@case ("mention") {<span class="mention">{{ part.text }}</span>}@case ("job") {@if (jobLinks?.has(part.jobNumber ?? 0)) {<button type="button" class="job-link" (click)="openJob($event, part.jobNumber ?? 0)" data-testid="job-link">{{ part.text }}</button>} @else {{{ part.text }}}}@default {{{ part.text }}}}}</ng-template
    >
    <div class="blocks" [class.clamped]="clamped()" [style.--max-lines]="maxLines()" data-testid="rich-text">
      @for (block of blocks(); track $index) {
        @switch (block.kind) {
          @case ("paragraph") {
            <p>
              @for (line of block.lines; track $index) {
                @if (!$first) {
                  <br />
                }
                <ng-container *ngTemplateOutlet="inline; context: { $implicit: line }" />
              }
            </p>
          }
          @case ("heading") {
            <p class="heading"><ng-container *ngTemplateOutlet="inline; context: { $implicit: block.parts }" /></p>
          }
          @case ("list") {
            @if (block.ordered) {
              <ol [attr.start]="block.start === 1 ? null : block.start">
                @for (item of block.items; track $index) {
                  <li><ng-container *ngTemplateOutlet="inline; context: { $implicit: item }" /></li>
                }
              </ol>
            } @else {
              <ul>
                @for (item of block.items; track $index) {
                  <li><ng-container *ngTemplateOutlet="inline; context: { $implicit: item }" /></li>
                }
              </ul>
            }
          }
          @case ("quote") {
            <blockquote>
              @for (line of block.lines; track $index) {
                @if (!$first) {
                  <br />
                }
                <ng-container *ngTemplateOutlet="inline; context: { $implicit: line }" />
              }
            </blockquote>
          }
          @case ("table") {
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    @for (cell of block.header; track $index) {
                      <th><ng-container *ngTemplateOutlet="inline; context: { $implicit: cell }" /></th>
                    }
                  </tr>
                </thead>
                <tbody>
                  @for (row of block.rows; track $index) {
                    <tr>
                      @for (cell of row; track $index) {
                        <td><ng-container *ngTemplateOutlet="inline; context: { $implicit: cell }" /></td>
                      }
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
          @case ("rule") {
            <hr />
          }
          @case ("code") {
            <orca-code-block [text]="block.text" [language]="block.language" data-testid="code-block" />
          }
        }
      }
    </div>
    @if (long() && expandable()) {
      <button type="button" class="more" (click)="toggle($event)" [attr.aria-expanded]="expanded()" data-testid="rich-text-more">
        {{ expanded() ? t("chat.richText.showLess") : t("chat.richText.showMore") }}
      </button>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 1);
      min-inline-size: 0;
      overflow-wrap: anywhere;
      justify-items: start;
    }
    .blocks {
      display: grid;
      gap: calc(var(--spacing) * 2);
      min-inline-size: 0;
      inline-size: 100%;
    }
    .blocks.clamped {
      max-block-size: calc(var(--max-lines) * 1.5em);
      overflow: hidden;
      mask-image: linear-gradient(to bottom, #000 calc(100% - 3em), transparent);
    }
    p,
    ul,
    ol,
    blockquote,
    hr {
      margin: 0;
    }
    .heading {
      font-weight: 600;
    }
    ul,
    ol {
      padding-inline-start: calc(var(--spacing) * 5);
      display: grid;
      gap: calc(var(--spacing) * 0.5);
    }
    blockquote {
      padding-inline-start: calc(var(--spacing) * 3);
      border-inline-start: 3px solid var(--border);
      color: var(--muted-foreground);
    }
    hr {
      border: 0;
      border-block-start: var(--border-width) solid var(--border);
    }
    .inline-code {
      font-family: var(--font-mono, ui-monospace, monospace);
      font-size: 0.875em;
      padding: 0.1em 0.35em;
      border: var(--border-width) solid var(--border);
      border-radius: 4px;
      background: var(--muted);
      color: var(--foreground);
      overflow-wrap: anywhere;
    }
    a {
      color: var(--primary);
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .job-link {
      padding: 0;
      border: 0;
      background: none;
      color: var(--primary);
      font: inherit;
      font-weight: 600;
      text-decoration: underline;
      text-underline-offset: 2px;
      cursor: pointer;
    }
    .mention {
      padding: 0 0.3rem;
      border-radius: calc(var(--radius) / 2);
      background: var(--accent);
      color: var(--accent-foreground);
      font-weight: 500;
    }
    .table-wrap {
      max-inline-size: 100%;
      overflow-x: auto;
    }
    table {
      border-collapse: collapse;
      font-size: var(--text-sm);
    }
    th,
    td {
      padding: calc(var(--spacing) * 1) calc(var(--spacing) * 2.5);
      border: var(--border-width) solid var(--border);
      text-align: start;
      vertical-align: top;
    }
    th {
      background: var(--muted);
      font-weight: 600;
    }
    .more {
      padding: 0;
      border: 0;
      background: none;
      color: var(--primary);
      font: inherit;
      font-size: var(--text-sm);
      cursor: pointer;
    }
  `,
})
export class RichText {
  protected readonly t = t;
  protected readonly jobLinks = inject(JOB_LINKS, { optional: true });
  readonly text = input.required<string>();
  /** From this many (estimated) lines on the text is shortened; `null` always shows everything. */
  readonly maxLines = input<number | null>(null);
  /** Whether a shortened text can be expanded. */
  readonly expandable = input(true);

  protected readonly blocks = computed(() => richBlocks(this.text()));
  protected readonly expanded = signal(false);
  /** Long means: clearly more than `maxLines`, so that a button does not appear because of a single line. */
  protected readonly long = computed(() => {
    const max = this.maxLines();
    return max !== null && estimatedLines(this.text()) > max + (this.expandable() ? 2 : 0);
  });
  protected readonly clamped = computed(() => this.long() && !this.expanded());

  protected openJob(event: Event, jobNumber: number): void {
    event.stopPropagation();
    this.jobLinks?.open(jobNumber);
  }

  protected toggle(event: Event): void {
    event.stopPropagation();
    this.expanded.update((value) => !value);
  }
}
