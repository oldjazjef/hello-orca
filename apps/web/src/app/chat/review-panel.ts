import { NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideMaximize2 } from "@ng-icons/lucide";
import { type ChatQuestion, type ImageReview, type ProjectFile, REVIEW_COMMENT_MAX_LENGTH, REVIEW_MARKS_MAX, type ReviewMark, type ReviewVerdictInput } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { ImageGallery } from "../ui/image-viewer";
import { Pill } from "../ui/pill";
import { ChatStore } from "./chat-store";

/** The verdict being drafted for one image; `approved: null` = not decided yet. */
interface DraftVerdict {
  readonly approved: boolean | null;
  readonly comment: string;
  readonly marks: readonly ReviewMark[];
}

const UNDECIDED: DraftVerdict = { approved: null, comment: "", marks: [] };

/** Position of a click inside an element, relative (0..1), rounded to three digits. */
export function relativePosition(event: MouseEvent, element: Element): ReviewMark {
  const box = element.getBoundingClientRect();
  const clamp = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
  return { x: clamp(box.width === 0 ? 0 : (event.clientX - box.left) / box.width), y: clamp(box.height === 0 ? 0 : (event.clientY - box.top) / box.height) };
}

/**
 * Image review inside a question card (`request_review`): the reference's images, then the results; per image
 * "Fits" or "Reject" with a comment and marks. A click on an image opens it full screen; on a rejected image a click
 * marks the spot instead, and the link below opens it. After the review, approved images can be added to the
 * reference.
 */
@Component({
  selector: "orca-review-panel",
  imports: [ImageGallery, NgIcon, NgTemplateOutlet, Pill],
  providers: [provideIcons({ lucideMaximize2 })],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let r = review();
    <div class="review" orcaImageGallery data-testid="review-panel">
      @if (r.reference; as reference) {
        <div class="reference">
          <span class="caption">{{ t("chat.review.reference", { name: reference.name }) }}</span>
          <div class="ref-row">
            @for (image of reference.images; track image.id) {
              <a class="ref-link" [href]="url(image)" target="_blank" rel="noopener" [attr.data-viewer-image]="nameOf(image)" data-testid="review-reference-link">
                <img class="ref-img" [src]="url(image)" [alt]="t('chat.review.referenceAlt', { name: nameOf(image) })" loading="lazy" />
              </a>
            }
          </div>
        </div>
      } @else {
        <span class="caption">{{ t("chat.review.noReference") }}</span>
      }

      <span class="caption">{{ t("chat.review.results") }}</span>
      <ol class="results" role="list">
        @for (image of r.images; track image.id; let i = $index) {
          @let verdict = shown()[i] ?? undecided;
          <li class="result" [attr.data-verdict]="verdict.approved === null ? 'open' : verdict.approved ? 'approved' : 'rejected'" data-testid="review-image">
            <div class="frame">
              <ng-template #picture>
                <img [src]="url(image)" [alt]="t('chat.review.imageAlt', { index: i + 1, name: nameOf(image) })" (load)="setRatio(image, $event)" />
                @for (mark of verdict.marks; track $index) {
                  <span class="mark" [style.left.%]="mark.x * 100" [style.top.%]="mark.y * 100" [attr.aria-label]="t('chat.review.markLabel', { index: $index + 1 })">{{ $index + 1 }}</span>
                }
              </ng-template>
              @if (open() && verdict.approved === false) {
                <button type="button" class="image-button" [style.--ratio]="ratios().get(image.id)" (click)="addMark(i, $event)" [attr.aria-label]="t('chat.review.markHint')">
                  <ng-container *ngTemplateOutlet="picture" />
                </button>
              } @else {
                <a class="image-link" [style.--ratio]="ratios().get(image.id)" [href]="url(image)" target="_blank" rel="noopener" [attr.data-viewer-image]="nameOf(image)" data-testid="review-image-link">
                  <ng-container *ngTemplateOutlet="picture" />
                </a>
              }
            </div>
            <span class="image-label">
              {{ t("chat.review.imageLabel", { index: i + 1 }) }}
              @if (open() && verdict.approved === false) {
                <a class="enlarge" [href]="url(image)" target="_blank" rel="noopener" [attr.data-viewer-image]="nameOf(image)" data-testid="review-enlarge">
                  <ng-icon name="lucideMaximize2" size="0.75rem" aria-hidden="true" />
                  {{ t("chat.review.enlarge") }}
                </a>
              }
            </span>
            @if (open()) {
              <div class="verdict-buttons">
                <button type="button" class="btn btn-sm" [class.on-approve]="verdict.approved === true" [attr.aria-pressed]="verdict.approved === true" (click)="decide(i, true)" data-testid="review-approve">
                  ✓ {{ t("chat.review.approve") }}
                </button>
                <button type="button" class="btn btn-sm" [class.on-reject]="verdict.approved === false" [attr.aria-pressed]="verdict.approved === false" (click)="decide(i, false)" data-testid="review-reject">
                  ✗ {{ t("chat.review.reject") }}
                </button>
              </div>
              @if (verdict.approved === false) {
                <textarea
                  rows="2"
                  [maxLength]="maxLength"
                  [value]="verdict.comment"
                  (input)="setComment(i, $event)"
                  [placeholder]="t('chat.review.commentPlaceholder')"
                  data-testid="review-comment"
                ></textarea>
                <span class="hint">{{ t("chat.review.markHint") }}</span>
                @if (verdict.marks.length > 0) {
                  <button type="button" class="link" (click)="clearMarks(i)">{{ t("chat.review.clearMarks") }}</button>
                }
              }
            } @else if (verdict.approved !== null) {
              <orca-pill [variant]="verdict.approved ? 'success' : 'danger'">{{ verdict.approved ? t("chat.review.approved") : t("chat.review.rejected") }}</orca-pill>
              @if (verdict.comment !== "") {
                <span class="comment">{{ verdict.comment }}</span>
              }
              @if (verdict.approved && r.reference; as reference) {
                @if (added().has(image.id)) {
                  <span class="hint">{{ t("chat.review.addedToReference", { name: reference.name }) }}</span>
                } @else {
                  <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="addToReference(image)" data-testid="review-to-reference">{{ t("chat.review.toReference") }}</button>
                }
              }
            }
          </li>
        }
      </ol>

      @if (open()) {
        <textarea
          class="overall"
          rows="2"
          [maxLength]="maxLength"
          [value]="comment()"
          (input)="setOverall($event)"
          [placeholder]="t('chat.review.overallPlaceholder')"
          data-testid="review-overall"
        ></textarea>
        <div class="actions">
          <button type="button" class="btn btn-sm" [disabled]="busy()" (click)="approveAll()" data-testid="review-approve-all">{{ t("chat.review.approveAll") }}</button>
          <button type="button" class="btn btn-sm btn-primary" [disabled]="busy() || undecidedCount() > 0" (click)="send()" data-testid="review-send">{{ t("chat.review.send") }}</button>
          @if (undecidedCount() > 0) {
            <span class="hint">{{ t("chat.review.undecided", { count: undecidedCount() }) }}</span>
          }
        </div>
      } @else if (question().status === "answered") {
        @if (r.verdicts === null) {
          <p class="answer"><strong>{{ t("chat.review.answeredInWords", { name: question().answeredBy ?? t("chat.question.someone") }) }}</strong> {{ question().answerText }}</p>
        } @else if (question().answerText; as overall) {
          <p class="answer"><strong>{{ t("chat.review.by", { name: question().answeredBy ?? t("chat.question.someone") }) }}</strong> {{ overall }}</p>
        }
      }
      @if (error(); as message) {
        <p class="error" role="alert">{{ message }}</p>
      }
    </div>
  `,
  styles: `
    .review {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .caption {
      font-size: var(--text-xs);
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted-foreground);
    }
    .reference {
      display: grid;
      gap: calc(var(--spacing) * 1);
    }
    .ref-row {
      display: flex;
      gap: calc(var(--spacing) * 2);
      flex-wrap: wrap;
    }
    .ref-link {
      display: block;
      cursor: zoom-in;
    }
    .ref-img {
      display: block;
      inline-size: 4.5rem;
      block-size: 4.5rem;
      object-fit: contain;
      image-rendering: pixelated;
      background: var(--muted);
      border-radius: var(--radius);
      border: var(--border-width) solid var(--border);
    }
    .results {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(8.5rem, 1fr));
      gap: calc(var(--spacing) * 3);
    }
    .result {
      min-inline-size: 0;
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      align-content: start;
    }
    .result .btn {
      white-space: normal;
      max-inline-size: 100%;
    }
    .frame {
      display: grid;
      place-items: center;
      block-size: 6.5rem;
      background: var(--muted);
      border-radius: var(--radius);
      border: 2px solid var(--border);
      overflow: hidden;
    }
    .result[data-verdict="approved"] .frame {
      border-color: var(--success-fg);
    }
    .result[data-verdict="rejected"] .frame {
      border-color: var(--destructive);
    }
    /* As large as the shown image itself (not the frame), so that marks are relative to the image. */
    .image-button,
    .image-link {
      position: relative;
      display: block;
      inline-size: min(100%, 6.5rem * var(--ratio, 1));
      aspect-ratio: var(--ratio, 1);
      padding: 0;
      border: 0;
      background: none;
    }
    .image-button {
      cursor: crosshair;
    }
    .image-link {
      cursor: zoom-in;
    }
    .enlarge {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      color: var(--primary);
      cursor: zoom-in;
    }
    .image-button img,
    .image-link img {
      display: block;
      inline-size: 100%;
      block-size: 100%;
      object-fit: contain;
      image-rendering: pixelated;
    }
    .mark {
      position: absolute;
      transform: translate(-50%, -50%);
      inline-size: 1.4rem;
      block-size: 1.4rem;
      border-radius: 50%;
      border: 2px solid var(--destructive);
      background: color-mix(in oklch, var(--card) 70%, transparent);
      color: var(--destructive);
      font-size: var(--text-xs);
      font-weight: 700;
      display: grid;
      place-items: center;
      pointer-events: none;
    }
    .image-label {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: calc(var(--spacing) * 1);
      font-size: var(--text-xs);
      color: var(--muted-foreground);
    }
    .verdict-buttons {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 1);
    }
    .verdict-buttons .btn {
      flex: 1 1 auto;
      padding-inline: calc(var(--spacing) * 2);
    }
    .on-approve {
      background: var(--success-bg);
      color: var(--success-fg);
      border-color: var(--success-fg);
    }
    .on-reject {
      background: var(--danger-bg);
      color: var(--danger-fg);
      border-color: var(--danger-fg);
    }
    textarea {
      inline-size: 100%;
      font: inherit;
      font-size: var(--text-sm);
    }
    .actions {
      display: flex;
      gap: calc(var(--spacing) * 2);
      align-items: center;
      flex-wrap: wrap;
    }
    .hint {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .comment {
      font-size: var(--text-sm);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .link {
      justify-self: start;
      padding: 0;
      border: 0;
      background: none;
      color: var(--primary);
      font-size: var(--text-xs);
      cursor: pointer;
    }
    .answer {
      margin: 0;
      font-size: var(--text-sm);
      white-space: pre-wrap;
    }
    .error {
      margin: 0;
      color: var(--destructive);
      font-size: var(--text-sm);
    }
  `,
})
export class ReviewPanel {
  protected readonly t = t;
  readonly question = input.required<ChatQuestion>();
  readonly review = input.required<ImageReview>();

  private readonly api = inject(ApiClient);
  private readonly store = inject(ChatStore);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly maxLength = REVIEW_COMMENT_MAX_LENGTH;
  protected readonly undecided = UNDECIDED;
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly comment = signal("");
  /** Drafted verdicts by image index while the review is open. */
  protected readonly drafts = signal<readonly DraftVerdict[]>([]);
  /** Width divided by height of each loaded result (by file ID). */
  protected readonly ratios = signal<ReadonlyMap<string, number>>(new Map());
  /** Images already copied into the reference in this session. */
  protected readonly added = signal<ReadonlySet<string>>(new Set());

  protected readonly open = computed(() => this.question().status === "pending" && this.question().id !== undefined);

  /** What each image shows: the stored verdicts once reviewed, otherwise the draft. */
  protected readonly shown = computed<readonly DraftVerdict[]>(() => {
    const review = this.review();
    if (review.verdicts !== null) {
      return review.verdicts;
    }
    const drafts = this.drafts();
    return review.images.map((_, index) => drafts[index] ?? UNDECIDED);
  });

  protected readonly undecidedCount = computed(() => this.shown().filter((verdict) => verdict.approved === null).length);

  protected url(file: ProjectFile): string {
    const { workspaceId, projectId } = this.store.projectScope;
    return `${this.api.filesPath(workspaceId, projectId)}/${file.id}/content`;
  }

  protected nameOf(file: ProjectFile): string {
    return file.path.slice(file.path.lastIndexOf("/") + 1);
  }

  protected setRatio(image: ProjectFile, event: Event): void {
    const target = event.target;
    if (target instanceof HTMLImageElement && target.naturalWidth > 0 && target.naturalHeight > 0) {
      const ratio = target.naturalWidth / target.naturalHeight;
      this.ratios.update((ratios) => new Map(ratios).set(image.id, ratio));
    }
  }

  protected decide(index: number, approved: boolean): void {
    this.patch(index, (draft) => ({ ...draft, approved, ...(approved ? { marks: [] } : {}) }));
  }

  protected approveAll(): void {
    this.drafts.set(this.review().images.map(() => ({ approved: true, comment: "", marks: [] })));
  }

  protected setComment(index: number, event: Event): void {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement) {
      this.patch(index, (draft) => ({ ...draft, comment: target.value }));
    }
  }

  protected setOverall(event: Event): void {
    if (event.target instanceof HTMLTextAreaElement) {
      this.comment.set(event.target.value);
    }
  }

  protected addMark(index: number, event: MouseEvent): void {
    const target = event.currentTarget;
    if (!(target instanceof Element)) {
      return;
    }
    const mark = relativePosition(event, target);
    this.patch(index, (draft) => (draft.marks.length >= REVIEW_MARKS_MAX ? draft : { ...draft, marks: [...draft.marks, mark] }));
  }

  protected clearMarks(index: number): void {
    this.patch(index, (draft) => ({ ...draft, marks: [] }));
  }

  protected send(): void {
    const questionId = this.question().id;
    const verdicts: ReviewVerdictInput[] = [];
    for (const draft of this.shown()) {
      if (draft.approved === null) {
        return;
      }
      verdicts.push({ approved: draft.approved, comment: draft.approved ? "" : draft.comment.trim(), marks: draft.approved ? [] : [...draft.marks] });
    }
    if (questionId === undefined || this.busy()) {
      return;
    }
    const { workspaceId, projectId } = this.store.projectScope;
    this.busy.set(true);
    this.error.set(null);
    this.api
      .answerReview(workspaceId, projectId, questionId, { verdicts, comment: this.comment().trim() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("chat.review.sendFailed")));
        },
      });
  }

  protected addToReference(image: ProjectFile): void {
    const reference = this.review().reference;
    if (reference === null || this.busy()) {
      return;
    }
    const { workspaceId, projectId } = this.store.projectScope;
    this.busy.set(true);
    this.error.set(null);
    this.api
      .addReferenceImage(workspaceId, projectId, reference.slug, image.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.added.update((ids) => new Set([...ids, image.id]));
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("chat.review.addFailed")));
        },
      });
  }

  private patch(index: number, change: (draft: DraftVerdict) => DraftVerdict): void {
    const current = this.shown();
    this.drafts.set(current.map((draft, at) => (at === index ? change(draft) : draft)));
  }
}
