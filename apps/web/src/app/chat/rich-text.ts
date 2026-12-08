import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";

// Einfaches Markdown für Antworten von Agents im Chat: Absätze, Überschriften, Aufzählungen, Codeblöcke, **fett**,
// *kursiv* und `Code`. Kein HTML: Die Blöcke werden mit Angular-Templates gerendert, Text bleibt Text.

/** Ein Stück Text innerhalb einer Zeile. */
export interface InlinePart {
  readonly text: string;
  readonly style: "plain" | "strong" | "em" | "code";
}

export type RichBlock =
  | { readonly kind: "paragraph"; readonly lines: readonly (readonly InlinePart[])[] }
  | { readonly kind: "heading"; readonly parts: readonly InlinePart[] }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly (readonly InlinePart[])[] }
  | { readonly kind: "code"; readonly text: string };

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;
const FENCE = /^\s*```/;

/** Zerlegt einen Text in Blöcke. Unbekanntes bleibt als Absatz stehen. */
export function richBlocks(text: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: InlinePart[][] = [];
  let list: { ordered: boolean; items: InlinePart[][] } | undefined;

  const flush = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", lines: paragraph });
      paragraph = [];
    }
    if (list !== undefined) {
      blocks.push({ kind: "list", ordered: list.ordered, items: list.items });
      list = undefined;
    }
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (FENCE.test(line)) {
      flush();
      const code: string[] = [];
      index++;
      while (index < lines.length && !FENCE.test(lines[index] ?? "")) {
        code.push(lines[index] ?? "");
        index++;
      }
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      flush();
      blocks.push({ kind: "heading", parts: inlineParts(heading[1] ?? "") });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet === null ? NUMBERED.exec(line) : null;
    const item = bullet ?? numbered;
    if (item !== null) {
      const ordered = numbered !== null;
      if (paragraph.length > 0 || (list !== undefined && list.ordered !== ordered)) {
        flush();
      }
      list ??= { ordered, items: [] };
      list.items.push(inlineParts(item[1] ?? ""));
      continue;
    }
    if (list !== undefined) {
      flush();
    }
    paragraph.push(inlineParts(line));
  }
  flush();
  return blocks;
}

/** Zerlegt eine Zeile in Text, **fett**, *kursiv* und `Code`. Nicht geschlossene Marker bleiben Text. */
export function inlineParts(line: string): InlinePart[] {
  const parts: InlinePart[] = [];
  const pattern = /`([^`]+)`|\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?!\s)([^*]+?)\*(?![\w*])/g;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    if (match.index > last) {
      parts.push({ text: line.slice(last, match.index), style: "plain" });
    }
    if (match[1] !== undefined) {
      parts.push({ text: match[1], style: "code" });
    } else if (match[2] !== undefined || match[3] !== undefined) {
      parts.push({ text: match[2] ?? match[3] ?? "", style: "strong" });
    } else {
      parts.push({ text: match[4] ?? "", style: "em" });
    }
    last = match.index + match[0].length;
  }
  if (last < line.length) {
    parts.push({ text: line.slice(last), style: "plain" });
  }
  return parts;
}

/** Zeigt einen Text mit einfachem Markdown (siehe `richBlocks`). */
@Component({
  selector: "orca-rich-text",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- Ohne Leerraum zwischen den Teilen, sonst entstehen Lücken um fett und Code. -->
    <ng-template #inline let-parts
      >@for (part of parts; track $index) {@switch (part.style) {@case ("strong") {<strong>{{ part.text }}</strong>}@case ("em") {<em>{{ part.text }}</em>}@case ("code") {<code>{{ part.text }}</code>}@default {{{ part.text }}}}}</ng-template
    >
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
            <ol>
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
        @case ("code") {
          <pre><code>{{ block.text }}</code></pre>
        }
      }
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 2);
      min-inline-size: 0;
      overflow-wrap: anywhere;
    }
    p,
    ul,
    ol,
    pre {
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
    code {
      font-family: var(--font-mono, ui-monospace, monospace);
      font-size: 0.9em;
      padding: 0 0.25em;
      border-radius: 4px;
      background: var(--muted);
    }
    pre {
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--radius, 6px);
      background: var(--muted);
      overflow-x: auto;
      white-space: pre;
    }
    pre code {
      padding: 0;
      background: none;
    }
  `,
  imports: [NgTemplateOutlet],
})
export class RichText {
  readonly text = input.required<string>();
  protected readonly blocks = computed(() => richBlocks(this.text()));
}
