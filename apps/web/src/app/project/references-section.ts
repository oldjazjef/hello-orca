import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  type ProjectFile,
  type ProjectReference,
  type ReferenceHistoryEntry,
  ReferenceKind,
  type ReferenceSheet,
  type ReferenceSheetInput,
  type ReferenceSlug,
  referencePrefix,
  slugifyReferenceName,
  templatePlaceholders,
} from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { MentionField } from "../chat/mention-field";
import { formatDateTime, t } from "../i18n/i18n";
import { ImageGallery, ImageViewerState, isPlainClick } from "../ui/image-viewer";
import { Pill } from "../ui/pill";

/** A decision in the form; `at` and `by` are missing until the server has saved it. */
interface DraftDecision {
  readonly at?: string;
  readonly by: string;
  readonly decision: string;
  readonly reason: string;
}

/** The editable fields of a sheet in the form (traits as text, one per line). The history is read-only. */
interface Draft {
  readonly name: string;
  readonly kind: ReferenceKind;
  readonly description: string;
  readonly context: string;
  readonly traits: string;
  readonly decisions: readonly DraftDecision[];
  readonly palette: readonly string[];
  readonly promptTemplate: string;
  /** Files outside the reference's folder; they get here when a file is moved out of it in Files. */
  readonly linkedFiles: readonly string[];
}

const EMPTY_DRAFT: Draft = { name: "", kind: "style", description: "", context: "", traits: "", decisions: [], palette: [], promptTemplate: "", linkedFiles: [] };

/**
 * Form fields → sheet (empty lines and surrounding spaces of the traits dropped, empty decisions dropped, colours in
 * lowercase). The server keeps the history and dates new decisions.
 */
export function draftToSheet(draft: Draft): ReferenceSheetInput {
  return {
    version: 1,
    name: draft.name.trim(),
    kind: draft.kind,
    description: draft.description.trim(),
    context: draft.context.trim(),
    traits: draft.traits
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== ""),
    decisions: draft.decisions
      .filter((decision) => decision.decision.trim() !== "")
      .map((decision) => ({ ...(decision.at === undefined ? {} : { at: decision.at }), by: decision.by, decision: decision.decision.trim(), reason: decision.reason.trim() })),
    palette: draft.palette.map((color) => color.toLowerCase()),
    promptTemplate: draft.promptTemplate.trim(),
    linkedFiles: [...draft.linkedFiles],
  };
}

export function sheetToDraft(sheet: ReferenceSheet): Draft {
  return {
    name: sheet.name,
    kind: sheet.kind,
    description: sheet.description,
    context: sheet.context,
    traits: sheet.traits.join("\n"),
    decisions: sheet.decisions,
    palette: sheet.palette,
    promptTemplate: sheet.promptTemplate,
    linkedFiles: sheet.linkedFiles,
  };
}

/** Next unused colour suggestion for the palette. */
const DEFAULT_COLORS = ["#d9452b", "#f2c9a0", "#2f5fb3", "#5b3a1e", "#222222", "#ffffff", "#3fa34d", "#f2c230"];

/**
 * References of a project (style guides, brands, characters, templates…) in the "References" view of Files: a card per reference and an
 * editor for sheet and images. Sheets and images live in Files under `references/<slug>/`.
 */
@Component({
  selector: "orca-references",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImageGallery, MentionField, Pill],
  template: `
    <section class="section" aria-labelledby="references-heading" data-testid="references">
      <div class="section-head">
        <div>
          <h2 id="references-heading">{{ t("references.heading") }}</h2>
          <p class="hint">{{ t("references.description") }}</p>
        </div>
        <button type="button" class="btn" (click)="startNew()" [disabled]="busy()" data-testid="references-add">{{ t("references.add") }}</button>
      </div>

      <div class="ref-body" data-testid="references-body">

      @if (loadError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }

      @if (references(); as list) {
        @if (list.length === 0 && editing() === null) {
          <p class="hint card card--dashed" data-testid="references-empty">{{ t("references.empty") }}</p>
        }
        @if (list.length > 0) {
          <ul class="ref-grid" role="list">
            @for (reference of list; track reference.slug) {
              <li>
                <!-- A click on an image shows it full screen; anywhere else on the card opens the editor. -->
                <div class="ref-card" [class.selected]="editing()?.slug === reference.slug">
                  <div class="thumbs">
                    @for (image of reference.images.slice(0, 3); track image.id) {
                      <a class="thumb" [href]="contentUrl(image)" target="_blank" rel="noopener" (click)="openImage($event, reference, $index)" data-testid="reference-thumb">
                        <img [src]="contentUrl(image)" [alt]="nameOf(image.path)" loading="lazy" />
                      </a>
                    } @empty {
                      <span class="thumb-empty"></span>
                    }
                  </div>
                  <button type="button" class="ref-open" (click)="open(reference)" [attr.aria-pressed]="editing()?.slug === reference.slug" data-testid="reference-card">
                    <span class="ref-name">{{ reference.sheet?.name ?? reference.slug }}</span>
                    <span class="ref-meta">
                      @if (reference.sheet; as sheet) {
                        <orca-pill variant="info">{{ kindLabel(sheet.kind) }}</orca-pill>
                      } @else {
                        <orca-pill variant="warning">{{ t("references.invalid") }}</orca-pill>
                      }
                      <span class="hint">{{ imageCount(reference.images.length) }}</span>
                      @if (reference.files.length > 0) {
                        <span class="hint">{{ fileCount(reference.files.length) }}</span>
                      }
                    </span>
                  </button>
                </div>
              </li>
            }
          </ul>
        }
      } @else if (loadError() === undefined) {
        <p class="hint" role="status">{{ t("references.loading") }}</p>
      }

      @if (editing(); as current) {
        <form class="card editor" (submit)="$event.preventDefault(); save()" data-testid="reference-editor">
          <div class="editor-head">
            <h3>{{ current.slug === null ? t("references.form.newHeading") : draft().name || current.slug }}</h3>
            @if (slug(); as folderSlug) {
              <span class="hint mono">{{ t("references.form.folder", { path: prefixOf(folderSlug) }) }}</span>
            }
          </div>

          <p class="hint">{{ t("chat.composer.context.fieldHint") }}</p>

          <div class="row">
            <label class="field grow">
              {{ t("references.form.name") }}
              <input
                [value]="draft().name"
                (input)="patch({ name: value($event) })"
                [attr.placeholder]="t('references.form.namePlaceholder')"
                maxlength="80"
                required
                data-testid="reference-name"
              />
            </label>
            <label class="field">
              {{ t("references.form.kind") }}
              <select [value]="draft().kind" (change)="patchKind($event)" data-testid="reference-kind">
                @for (kind of kinds; track kind) {
                  <option [value]="kind" [selected]="draft().kind === kind">{{ kindLabel(kind) }}</option>
                }
              </select>
            </label>
          </div>
          @if (slugProblem(); as problem) {
            <p class="field-error">{{ problem }}</p>
          }

          <label class="field">
            {{ t("references.form.descriptionLabel") }}
            <textarea
              rows="2"
              maxlength="2000"
              [value]="draft().description"
              (input)="patch({ description: value($event) })"
              [attr.placeholder]="t('references.form.descriptionPlaceholder')"
              [orcaMentions]="{ workspaceId: workspaceId(), projectId: projectId() }"
              data-testid="reference-description"
            ></textarea>
          </label>

          <label class="field">
            {{ t("references.form.context") }}
            <span class="hint">{{ t("references.form.contextHint") }}</span>
            <textarea
              [rows]="rowsFor(draft().context, 3)"
              maxlength="8000"
              [value]="draft().context"
              (input)="patch({ context: value($event) })"
              [attr.placeholder]="t('references.form.contextPlaceholder')"
              [orcaMentions]="{ workspaceId: workspaceId(), projectId: projectId() }"
              data-testid="reference-context"
            ></textarea>
          </label>

          <div class="images" data-testid="reference-images">
            <div>
              <span class="label">{{ t("references.form.referenceImages") }}</span>
              <p class="hint">{{ t("references.form.imagesHint") }}</p>
            </div>
            @if (currentReference(); as reference) {
              <div class="image-row" orcaImageGallery>
                @for (image of reference.images; track image.id) {
                  <figure class="image">
                    <a class="image-link" [href]="contentUrl(image)" target="_blank" rel="noopener" [attr.data-viewer-image]="nameOf(image.path)" data-testid="reference-image-link">
                      <img [src]="contentUrl(image)" [alt]="nameOf(image.path)" />
                    </a>
                    <figcaption>{{ labelOf(image.path) }}</figcaption>
                    <button
                      type="button"
                      class="btn btn-sm btn-ghost danger remove-image"
                      (click)="removeImage(image)"
                      [disabled]="busy()"
                      [title]="removeLabel(image)"
                      [attr.aria-label]="removeLabel(image)"
                    >
                      ×
                    </button>
                  </figure>
                }
                @for (file of reference.files; track file.id) {
                  <span class="file-chip" data-testid="reference-file">
                    <a class="mono" [href]="contentUrl(file)" target="_blank" rel="noopener">{{ labelOf(file.path) }}</a>
                    <button
                      type="button"
                      class="btn btn-sm btn-ghost danger"
                      (click)="removeImage(file)"
                      [disabled]="busy()"
                      [title]="removeLabel(file)"
                      [attr.aria-label]="removeLabel(file)"
                    >
                      ×
                    </button>
                  </span>
                }
                @if (reference.images.length === 0 && reference.files.length === 0) {
                  <p class="hint">{{ t("references.form.noImages") }}</p>
                }
              </div>
              <label class="btn btn-sm upload">
                {{ t("references.form.addImages") }}
                <input type="file" multiple (change)="addImages($event)" [disabled]="busy()" data-testid="reference-image-input" />
              </label>
            } @else {
              <p class="hint">{{ t("references.form.imagesAfterSave") }}</p>
            }
          </div>

          <label class="field">
            {{ t("references.form.traits") }}
            <span class="hint">{{ t("references.form.traitsHint") }}</span>
            <textarea
              [rows]="rowsFor(draft().traits, 4)"
              [value]="draft().traits"
              (input)="patch({ traits: value($event) })"
              [attr.placeholder]="t('references.form.traitsPlaceholder')"
              [orcaMentions]="{ workspaceId: workspaceId(), projectId: projectId() }"
              data-testid="reference-traits"
            ></textarea>
          </label>

          <fieldset class="field decisions" data-testid="reference-decisions">
            <legend>{{ t("references.form.decisions") }}</legend>
            <span class="hint">{{ t("references.form.decisionsHint") }}</span>
            @for (decision of draft().decisions; track $index) {
              <div class="decision" data-testid="reference-decision">
                <div class="decision-fields">
                  <input
                    [value]="decision.decision"
                    (input)="patchDecision($index, { decision: value($event) })"
                    [attr.placeholder]="t('references.form.decisionPlaceholder')"
                    [attr.aria-label]="t('references.form.decisionLabel', { index: $index + 1 })"
                    maxlength="500"
                    [orcaMentions]="{ workspaceId: workspaceId(), projectId: projectId() }"
                    data-testid="reference-decision-text"
                  />
                  <input
                    [value]="decision.reason"
                    (input)="patchDecision($index, { reason: value($event) })"
                    [attr.placeholder]="t('references.form.reasonPlaceholder')"
                    [attr.aria-label]="t('references.form.reasonLabel', { index: $index + 1 })"
                    maxlength="1000"
                    [orcaMentions]="{ workspaceId: workspaceId(), projectId: projectId() }"
                    data-testid="reference-decision-reason"
                  />
                  <span class="hint">{{ decisionMeta(decision) }}</span>
                </div>
                <button type="button" class="btn btn-sm btn-ghost" (click)="removeDecision($index)" [attr.aria-label]="t('references.form.removeDecision', { index: $index + 1 })">×</button>
              </div>
            }
            <button type="button" class="btn btn-sm add-decision" (click)="addDecision()" [disabled]="draft().decisions.length >= 100" data-testid="reference-add-decision">
              {{ t("references.form.addDecision") }}
            </button>
          </fieldset>

          <fieldset class="field palette">
            <legend>{{ t("references.form.palette") }}</legend>
            <span class="hint">{{ t("references.form.paletteHint") }}</span>
            <div class="swatches">
              @for (color of draft().palette; track $index) {
                <span class="swatch">
                  <input
                    type="color"
                    [value]="color"
                    (input)="setColor($index, $event)"
                    [attr.aria-label]="t('references.form.colorLabel', { index: $index + 1 })"
                    data-testid="reference-color"
                  />
                  <span class="mono hint">{{ color }}</span>
                  <button type="button" class="btn btn-sm btn-ghost" (click)="removeColor($index)" [attr.aria-label]="t('references.form.removeColor', { color })">×</button>
                </span>
              }
              <button type="button" class="btn btn-sm" (click)="addColor()" [disabled]="draft().palette.length >= 64" data-testid="reference-add-color">
                {{ t("references.form.addColor") }}
              </button>
            </div>
          </fieldset>

          <label class="field">
            {{ t("references.form.template") }}
            <span class="hint">{{ t("references.form.templateHint", { example: "{subject}" }) }}</span>
            <textarea
              [rows]="rowsFor(draft().promptTemplate, 3)"
              class="mono"
              maxlength="4000"
              [value]="draft().promptTemplate"
              (input)="patch({ promptTemplate: value($event) })"
              [attr.placeholder]="t('references.form.templatePlaceholder', { example: '{subject}' })"
              [orcaMentions]="{ workspaceId: workspaceId(), projectId: projectId() }"
              data-testid="reference-template"
            ></textarea>
          </label>
          @if (placeholders().length > 0) {
            <p class="hint">
              {{ t("references.form.placeholders") }}
              @for (name of placeholders(); track name) {
                <code class="placeholder">{{ "{" + name + "}" }}</code>
              }
            </p>
          }

          @if (history().length > 0) {
            <details class="history" data-testid="reference-history">
              <summary>{{ t("references.form.history", { count: history().length }) }}</summary>
              <p class="hint">{{ t("references.form.historyHint") }}</p>
              <ol class="history-list" reversed>
                @for (entry of history(); track $index) {
                  <li>
                    <span class="hint">{{ entryMeta(entry) }}</span>
                    <span>{{ entryText(entry) }}</span>
                  </li>
                }
              </ol>
            </details>
          }

          @if (error(); as message) {
            <p class="field-error" role="alert" data-testid="reference-error">{{ message }}</p>
          }
          @if (saved()) {
            <p class="hint" role="status">{{ t("references.form.saved") }}</p>
          }

          <div class="actions">
            <button type="submit" class="btn btn-primary" [disabled]="busy() || slugProblem() !== undefined" data-testid="reference-save">{{ t("references.form.save") }}</button>
            <button type="button" class="btn btn-ghost" (click)="close()">{{ t("references.form.cancel") }}</button>
            @if (current.slug !== null) {
              <span class="spacer"></span>
              @if (confirmRemove()) {
                <span class="hint">{{ t("references.form.confirmRemove", { name: draft().name || current.slug }) }}</span>
                <button type="button" class="btn btn-destructive" (click)="remove(current.slug)" [disabled]="busy()" data-testid="reference-remove-confirm">
                  {{ t("references.form.confirmRemoveYes") }}
                </button>
                <button type="button" class="btn btn-ghost" (click)="confirmRemove.set(false)">{{ t("references.form.cancel") }}</button>
              } @else {
                <button type="button" class="btn btn-ghost danger" (click)="confirmRemove.set(true)" data-testid="reference-remove">{{ t("references.form.remove") }}</button>
              }
            }
          </div>
          @if (slug(); as agentSlug) {
            <p class="hint mono">{{ t("references.form.agentHint", { slug: agentSlug }) }}</p>
          }
        </form>
      }
      </div>
    </section>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-block-size: 0;
    }
    .section {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-block-size: 0;
    }
    /* Heading stays put; cards and editor scroll below it. */
    .ref-body {
      display: grid;
      gap: var(--stack-gap);
      align-content: start;
      flex: 1;
      min-block-size: 0;
      overflow-y: auto;
      padding-block-end: var(--section-gap);
    }
    .ref-grid {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(11rem, 1fr));
      gap: calc(var(--spacing) * 3);
    }
    .ref-card {
      position: relative;
      block-size: 100%;
      align-content: start;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 3);
      background: var(--card);
      color: var(--card-foreground);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
    }
    .ref-open {
      display: grid;
      gap: calc(var(--spacing) * 2);
      padding: 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    /* The button's click area covers the whole card; the images lie above it. */
    .ref-open::after {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: inherit;
    }
    .ref-card:hover {
      border-color: var(--input);
    }
    .ref-card.selected {
      border-color: var(--primary);
      box-shadow: 0 0 0 var(--focus-width) color-mix(in oklch, var(--ring) 25%, transparent);
    }
    .thumbs {
      display: flex;
      gap: calc(var(--spacing) * 1);
      block-size: 4.5rem;
    }
    .thumb,
    .thumb-empty {
      flex: 1;
      min-inline-size: 0;
    }
    .thumb {
      position: relative;
      z-index: 1;
    }
    .thumb,
    .image-link {
      display: block;
      cursor: zoom-in;
    }
    .thumb img,
    .thumb-empty {
      inline-size: 100%;
      block-size: 100%;
      object-fit: contain;
      image-rendering: pixelated;
      background: var(--muted);
      border-radius: calc(var(--radius) * 0.6);
    }
    .ref-name {
      font-weight: 600;
    }
    .ref-meta {
      display: flex;
      gap: calc(var(--spacing) * 2);
      align-items: center;
      flex-wrap: wrap;
    }
    .editor {
      display: grid;
      gap: calc(var(--spacing) * 4);
      margin-block-start: calc(var(--spacing) * 4);
    }
    .editor-head {
      display: flex;
      gap: calc(var(--spacing) * 3);
      align-items: baseline;
      flex-wrap: wrap;
    }
    .editor-head h3 {
      margin: 0;
      font-size: var(--text-lg);
    }
    .row {
      display: flex;
      gap: calc(var(--spacing) * 3);
      flex-wrap: wrap;
    }
    .grow {
      flex: 1;
      min-inline-size: 12rem;
    }
    .field {
      display: grid;
      gap: calc(var(--spacing) * 1);
      font-weight: 500;
    }
    .label,
    legend {
      font-weight: 500;
    }
    fieldset {
      border: 0;
      margin: 0;
      padding: 0;
    }
    .mono,
    textarea.mono {
      font-family: var(--font-mono);
    }
    .images {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .image-row {
      display: flex;
      gap: calc(var(--spacing) * 3);
      flex-wrap: wrap;
    }
    .file-chip {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 1);
      align-self: start;
      max-inline-size: 16rem;
      padding: calc(var(--spacing) * 1) calc(var(--spacing) * 2);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      font-size: var(--text-sm);
    }
    .file-chip a {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .image {
      position: relative;
      margin: 0;
      display: grid;
      gap: calc(var(--spacing) * 1);
      inline-size: 7.5rem;
    }
    .image img {
      display: block;
      inline-size: 100%;
      block-size: 7.5rem;
      object-fit: contain;
      image-rendering: pixelated;
      background: var(--muted);
      border-radius: var(--radius);
    }
    .image figcaption {
      font-size: var(--text-xs);
      color: var(--muted-foreground);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .remove-image {
      position: absolute;
      inset-block-start: calc(var(--spacing) * 1);
      inset-inline-end: calc(var(--spacing) * 1);
      background: var(--card);
    }
    .upload {
      justify-self: start;
      cursor: pointer;
    }
    .upload input {
      position: absolute;
      inline-size: 1px;
      block-size: 1px;
      opacity: 0;
    }
    .swatches {
      display: flex;
      gap: calc(var(--spacing) * 2);
      flex-wrap: wrap;
      align-items: center;
    }
    .swatch {
      display: inline-flex;
      gap: calc(var(--spacing) * 1);
      align-items: center;
      padding: calc(var(--spacing) * 1);
      border: var(--border-width) solid var(--border);
      border-radius: var(--radius);
    }
    .swatch input[type="color"] {
      inline-size: 2rem;
      block-size: 2rem;
      padding: 0;
      border: 0;
      background: none;
    }
    .decision {
      display: flex;
      gap: calc(var(--spacing) * 2);
      align-items: start;
      padding: calc(var(--spacing) * 2);
      border: var(--border-width) solid var(--border);
      border-radius: var(--radius);
    }
    .decision-fields {
      flex: 1;
      display: grid;
      gap: calc(var(--spacing) * 1);
      font-weight: 400;
    }
    .add-decision {
      justify-self: start;
    }
    .history summary {
      cursor: pointer;
      font-weight: 500;
    }
    .history-list {
      margin: calc(var(--spacing) * 2) 0 0;
      padding-inline-start: calc(var(--spacing) * 6);
      display: grid;
      gap: calc(var(--spacing) * 1);
      max-block-size: 20rem;
      overflow-y: auto;
    }
    .history-list li {
      display: grid;
      gap: 0;
    }
    .placeholder {
      margin-inline-start: calc(var(--spacing) * 1);
      padding: 0 calc(var(--spacing) * 1);
      border-radius: calc(var(--radius) * 0.5);
      background: var(--warning-bg);
      color: var(--warning-fg);
    }
    .actions {
      display: flex;
      gap: calc(var(--spacing) * 2);
      align-items: center;
      flex-wrap: wrap;
    }
    .spacer {
      flex: 1;
    }
    .danger {
      color: var(--destructive);
    }
  `,
})
export class ReferencesSection implements OnInit {
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly viewer = inject(ImageViewerState);

  protected readonly t = t;
  protected readonly kinds = ReferenceKind.options;
  protected readonly references = signal<ProjectReference[] | undefined>(undefined);
  protected readonly loadError = signal<string | undefined>(undefined);
  protected readonly error = signal<string | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly saved = signal(false);
  protected readonly confirmRemove = signal(false);
  /** The reference open in the editor; `slug: null` = new, not saved yet. */
  protected readonly editing = signal<{ slug: ReferenceSlug | null } | null>(null);
  protected readonly draft = signal<Draft>(EMPTY_DRAFT);

  /** Folder name: fixed once saved, otherwise derived from the name. */
  protected readonly slug = computed<ReferenceSlug | undefined>(() => this.editing()?.slug ?? slugifyReferenceName(this.draft().name));
  protected readonly currentReference = computed(() => {
    const slug = this.editing()?.slug ?? null;
    return slug === null ? undefined : this.references()?.find((reference) => reference.slug === slug);
  });
  protected readonly placeholders = computed(() => templatePlaceholders(this.draft().promptTemplate));
  /** History of the open reference, newest first. */
  protected readonly history = computed<readonly ReferenceHistoryEntry[]>(() => [...(this.currentReference()?.sheet?.history ?? [])].reverse());
  protected readonly slugProblem = computed<string | undefined>(() => {
    if (this.editing()?.slug !== null || this.draft().name.trim() === "") {
      return undefined;
    }
    const slug = this.slug();
    if (slug === undefined) {
      return t("references.form.folderInvalid");
    }
    return this.references()?.some((reference) => reference.slug === slug) === true ? t("references.form.folderTaken", { slug }) : undefined;
  });

  ngOnInit(): void {
    this.reload();
  }

  protected kindLabel(kind: ReferenceKind): string {
    return t(`references.kinds.${kind}`);
  }

  protected imageCount(count: number): string {
    return count === 1 ? t("references.images.one", { count }) : t("references.images.other", { count });
  }

  protected fileCount(count: number): string {
    return count === 1 ? t("references.otherFiles.one", { count }) : t("references.otherFiles.other", { count });
  }

  protected contentUrl(file: ProjectFile): string {
    return `${this.api.filesPath(this.workspaceId(), this.projectId())}/${file.id}/content`;
  }

  protected nameOf(path: string): string {
    return path.slice(path.lastIndexOf("/") + 1);
  }

  /** A file outside the reference's folder: only linked. */
  private isLinked(path: string): boolean {
    return this.currentReference()?.sheet?.linkedFiles.includes(path) === true;
  }

  /** Name of a file in the folder, the whole path of a linked one. */
  protected labelOf(path: string): string {
    return this.isLinked(path) ? path : this.nameOf(path);
  }

  protected removeLabel(file: ProjectFile): string {
    return this.isLinked(file.path) ? t("references.form.unlink", { name: file.path }) : t("references.form.removeImage", { name: this.nameOf(file.path) });
  }

  protected prefixOf(slug: ReferenceSlug): string {
    return referencePrefix(slug);
  }

  /** Rows of a textarea: enough for the text plus one empty line, at least `min`, at most 14. */
  protected rowsFor(text: string, min: number): number {
    return Math.min(14, Math.max(min, text.split("\n").length + 1));
  }

  protected value(event: Event): string {
    const target = event.target;
    return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement ? target.value : "";
  }

  protected patch(change: Partial<Draft>): void {
    this.draft.update((draft) => ({ ...draft, ...change }));
    this.saved.set(false);
  }

  protected patchKind(event: Event): void {
    const kind = ReferenceKind.safeParse(this.value(event));
    if (kind.success) {
      this.patch({ kind: kind.data });
    }
  }

  protected addDecision(): void {
    this.patch({ decisions: [...this.draft().decisions, { by: "", decision: "", reason: "" }] });
  }

  protected patchDecision(index: number, change: Partial<Pick<DraftDecision, "decision" | "reason">>): void {
    this.patch({ decisions: this.draft().decisions.map((decision, at) => (at === index ? { ...decision, ...change } : decision)) });
  }

  protected removeDecision(index: number): void {
    this.patch({ decisions: this.draft().decisions.filter((_, at) => at !== index) });
  }

  /** "18.12.2026 · Eme" for a saved decision, "new" for one not saved yet. */
  protected decisionMeta(decision: DraftDecision): string {
    if (decision.at === undefined) {
      return t("references.form.decisionNew");
    }
    const date = formatDateTime(decision.at, { day: "numeric", month: "numeric", year: "numeric" });
    return decision.by === "" ? date : `${date} · ${decision.by}`;
  }

  protected entryMeta(entry: ReferenceHistoryEntry): string {
    const date = formatDateTime(entry.at, { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
    return entry.by === "" ? date : `${date} · ${entry.by}`;
  }

  /** E.g. "Decision: Mira wears no hat" or "Edited: description, palette". */
  protected entryText(entry: ReferenceHistoryEntry): string {
    const kind = t(`references.history.${entry.kind}`);
    if (entry.kind === "edited") {
      const fields = (entry.fields ?? []).map((field) => t(`references.fields.${field}`)).join(", ");
      return fields === "" ? kind : `${kind}: ${fields}`;
    }
    return entry.text === "" ? kind : `${kind}: ${entry.text}`;
  }

  protected setColor(index: number, event: Event): void {
    const color = this.value(event);
    this.patch({ palette: this.draft().palette.map((entry, at) => (at === index ? color : entry)) });
  }

  protected addColor(): void {
    const palette = this.draft().palette;
    const next = DEFAULT_COLORS.find((color) => !palette.includes(color)) ?? "#808080";
    this.patch({ palette: [...palette, next] });
  }

  protected removeColor(index: number): void {
    this.patch({ palette: this.draft().palette.filter((_, at) => at !== index) });
  }

  protected startNew(): void {
    this.editing.set({ slug: null });
    this.draft.set(EMPTY_DRAFT);
    this.resetMessages();
  }

  protected open(reference: ProjectReference): void {
    this.editing.set({ slug: reference.slug });
    this.draft.set(reference.sheet === null ? { ...EMPTY_DRAFT, name: reference.slug } : sheetToDraft(reference.sheet));
    this.resetMessages();
  }

  /** Shows an image of a card full screen, with all images of the reference to browse (the card itself shows only three). */
  protected openImage(event: MouseEvent, reference: ProjectReference, index: number): void {
    if (!isPlainClick(event)) {
      return;
    }
    event.preventDefault();
    this.viewer.open(
      reference.images.map((image) => ({ src: this.contentUrl(image), name: this.nameOf(image.path) })),
      index,
    );
  }

  protected close(): void {
    this.editing.set(null);
    this.resetMessages();
  }

  protected save(): void {
    const slug = this.slug();
    if (slug === undefined || this.slugProblem() !== undefined) {
      this.error.set(this.slugProblem() ?? t("references.form.folderInvalid"));
      return;
    }
    this.busy.set(true);
    this.error.set(undefined);
    this.api
      .saveReference(this.workspaceId(), this.projectId(), slug, draftToSheet(this.draft()))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (reference) => {
          this.busy.set(false);
          this.saved.set(true);
          this.editing.set({ slug: reference.slug });
          this.upsert(reference);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("references.form.saveFailed")));
        },
      });
  }

  protected remove(slug: ReferenceSlug): void {
    this.busy.set(true);
    this.api
      .removeReference(this.workspaceId(), this.projectId(), slug)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.editing.set(null);
          this.resetMessages();
          this.references.update((list) => list?.filter((reference) => reference.slug !== slug));
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("references.form.removeFailed")));
        },
      });
  }

  protected addImages(event: Event): void {
    const target = event.target;
    const slug = this.editing()?.slug ?? null;
    if (!(target instanceof HTMLInputElement) || slug === null) {
      return;
    }
    const files = Array.from(target.files ?? []);
    target.value = "";
    this.error.set(undefined);
    this.busy.set(true);
    this.uploadNext(slug, files, 0);
  }

  /** Deletes a file of the reference; a linked file lies elsewhere in Files and only loses its link. */
  protected removeImage(image: ProjectFile): void {
    if (this.isLinked(image.path)) {
      this.unlink(image.path);
      return;
    }
    this.busy.set(true);
    this.api
      .removeFile(this.workspaceId(), this.projectId(), image.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.reload();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("references.form.removeFailed")));
        },
      });
  }

  /** Saves the stored sheet without the link; unsaved changes in the form stay as they are. */
  private unlink(path: string): void {
    const reference = this.currentReference();
    if (reference === undefined || reference.sheet === null) {
      return;
    }
    const without = (paths: readonly string[]): string[] => paths.filter((entry) => entry !== path);
    this.busy.set(true);
    this.api
      .saveReference(this.workspaceId(), this.projectId(), reference.slug, { ...reference.sheet, linkedFiles: without(reference.sheet.linkedFiles) })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (saved) => {
          this.busy.set(false);
          this.draft.update((draft) => ({ ...draft, linkedFiles: without(draft.linkedFiles) }));
          this.upsert(saved);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("references.form.saveFailed")));
        },
      });
  }

  private uploadNext(slug: ReferenceSlug, files: readonly File[], index: number): void {
    const file = files[index];
    if (file === undefined) {
      this.busy.set(false);
      this.reload();
      return;
    }
    const name = file.name.replace(/[/\\]/g, "-").trim() || `file-${String(index + 1)}`;
    this.api
      .uploadFile(this.workspaceId(), this.projectId(), `${referencePrefix(slug)}${name}`, file)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.uploadNext(slug, files, index + 1);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("references.form.imageFailed", { name: file.name })));
          this.reload();
        },
      });
  }

  private upsert(reference: ProjectReference): void {
    this.references.update((list) => {
      const others = (list ?? []).filter((entry) => entry.slug !== reference.slug);
      return [...others, reference].sort((a, b) => (a.sheet?.name ?? a.slug).localeCompare(b.sheet?.name ?? b.slug));
    });
  }

  private resetMessages(): void {
    this.error.set(undefined);
    this.saved.set(false);
    this.confirmRemove.set(false);
  }

  private reload(): void {
    this.api
      .listReferences(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => {
          this.references.set(list.references);
          this.loadError.set(undefined);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("references.loadFailed")));
        },
      });
  }
}
