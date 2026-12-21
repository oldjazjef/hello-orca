import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { type AnswerQuestionRequestInput, type ChatQuestion, MESSAGE_MAX_LENGTH, type QuestionStatus } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Pill, type PillVariant } from "../ui/pill";
import { ChatStore } from "./chat-store";
import { ReviewPanel } from "./review-panel";

/**
 * Whether a message is the main-chat copy of a question that is no longer open (answered or closed). The work has moved
 * on in its thread then, and the copy would otherwise stay at the bottom of the main chat as if it still waited; the
 * question and its answer remain in the thread, and the job card shows the progress.
 */
export function isSettledQuestionCopy(message: { readonly question: ChatQuestion | null }): boolean {
  return message.question !== null && message.question.mirror && message.question.status !== "pending";
}

/** Label of a review's state in the active language. */
export function reviewStatusLabel(status: QuestionStatus): string {
  switch (status) {
    case "pending":
      return t("chat.review.status.pending");
    case "answered":
      return t("chat.review.status.answered");
    case "closed":
      return t("chat.review.status.closed");
  }
}

/** Label of a question's state in the active language. */
export function questionStatusLabel(status: QuestionStatus): string {
  switch (status) {
    case "pending":
      return t("chat.question.status.pending");
    case "answered":
      return t("chat.question.status.answered");
    case "closed":
      return t("chat.question.status.closed");
  }
}

function statusVariant(status: QuestionStatus): PillVariant {
  switch (status) {
    case "pending":
      return "warning";
    case "answered":
      return "success";
    case "closed":
      return "neutral";
  }
}

/**
 * Answer card for a question from an agent or the coordinator (`ask_human`), in the main chat and in the thread. Like
 * the decision cards in Claude Desktop: 2 to 4 options with a sentence on what happens then, one recommended, plus a
 * free answer. The answer applies in both places; if the question is already answered in the other place, the card
 * shows the result.
 */
@Component({
  selector: "orca-question-card",
  host: { "[class.has-review]": "question().review !== null" },
  imports: [Pill, ReviewPanel],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let q = question();
    <section class="question" [class.question--review]="q.review !== null" [attr.data-status]="q.status" [attr.aria-label]="t('chat.question.ariaLabel', { status: statusLabel(q.status) })" data-testid="question-card">
      <header class="head">
        <orca-pill [variant]="variant(q.status)" data-testid="question-status">{{ q.review === null ? statusLabel(q.status) : reviewStatusLabel(q.status) }}</orca-pill>
        @if (jobLabel(); as label) {
          <button type="button" class="link" (click)="openThread.emit()" data-testid="question-open-thread">{{ t("chat.question.openThreadLink", { label }) }}</button>
        }
      </header>
      @if (q.review; as review) {
        <orca-review-panel [question]="q" [review]="review" />
      } @else {
      @if (q.options.length > 0) {
        <ol class="options" role="list">
          @for (option of q.options; track $index) {
            <li>
              <button
                type="button"
                class="option"
                [class.recommended]="q.recommended === $index"
                [class.chosen]="q.choice === $index"
                [disabled]="!open() || busy()"
                [attr.aria-pressed]="q.choice === $index"
                (click)="choose($index)"
                data-testid="question-option"
              >
                <span class="num" aria-hidden="true">{{ $index + 1 }}</span>
                <span class="option-text">
                  <span class="label">
                    {{ option.label }}
                    @if (q.recommended === $index) {
                      <orca-pill variant="info">{{ t("chat.question.recommended") }}</orca-pill>
                    }
                    @if (q.choice === $index) {
                      <orca-pill variant="success">{{ t("chat.question.chosen") }}</orca-pill>
                    }
                  </span>
                  @if (option.description !== "") {
                    <span class="description">{{ option.description }}</span>
                  }
                </span>
              </button>
            </li>
          }
        </ol>
      }
      @if (open()) {
        <form class="free" (submit)="$event.preventDefault(); sendText()">
          <input
            type="text"
            [placeholder]="q.options.length > 0 ? t('chat.question.placeholderWithOptions') : t('chat.question.placeholder')"
            [value]="text()"
            (input)="setText($event)"
            [maxLength]="maxLength"
            [disabled]="busy()"
            [attr.aria-label]="t('chat.question.ownAnswer')"
            data-testid="question-text"
          />
          <button type="submit" class="btn btn-sm" [disabled]="busy() || text().trim() === ''" data-testid="question-send">{{ t("chat.question.answer") }}</button>
        </form>
        @if (q.mirror) {
          <p class="hint">{{ t("chat.question.alsoInThread") }}</p>
        } @else {
          <p class="hint">{{ t("chat.question.alsoInMainChat") }}</p>
        }
      } @else if (q.status === "answered") {
        <p class="answer" data-testid="question-answer">
          <strong>{{ q.answeredBy ?? t("chat.question.someone") }}</strong>
          @if (chosenLabel(); as label) {
            {{ q.answerText === null ? t("chat.question.choseEnd", { label }) : t("chat.question.choseColon", { label }) }}
          } @else {
            {{ q.answerText === null ? t("chat.question.answeredEnd") : t("chat.question.answeredColon") }}
          }
          @if (q.answerText; as answer) {
            <span class="answer-text">{{ answer }}</span>
          }
        </p>
      }
      }
      @if (error(); as message) {
        <p class="error" role="alert">{{ message }}</p>
      }
    </section>
  `,
  styles: `
    .question {
      display: grid;
      gap: calc(var(--spacing) * 2);
      inline-size: min(100%, 36rem);
      margin-block-start: calc(var(--spacing) * 1);
      padding: calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-inline-start: 3px solid var(--warning-fg);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-xs);
    }
    :host(.has-review) {
      display: block;
      inline-size: min(100%, 46rem);
    }
    .question.question--review {
      inline-size: 100%;
    }
    .question[data-status="answered"] {
      border-inline-start-color: var(--success-fg);
    }
    .question[data-status="closed"] {
      border-inline-start-color: var(--border);
      opacity: 0.8;
    }
    .head {
      display: flex;
      gap: calc(var(--spacing) * 2);
      align-items: center;
    }
    .link {
      margin-inline-start: auto;
      padding: 0;
      border: 0;
      background: none;
      color: var(--primary);
      font: inherit;
      font-size: var(--text-sm);
      cursor: pointer;
    }
    .options {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .option {
      display: flex;
      gap: calc(var(--spacing) * 2.5);
      align-items: flex-start;
      inline-size: 100%;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      background: var(--background);
      color: var(--foreground);
      font: inherit;
      text-align: start;
      cursor: pointer;
      transition: border-color 120ms, background-color 120ms;
    }
    .option:hover:not(:disabled) {
      border-color: var(--ring);
      background: var(--muted);
    }
    .option.recommended {
      border-color: color-mix(in oklch, var(--primary) 45%, var(--border));
    }
    .option.chosen {
      border-color: var(--ring);
      background: var(--info-bg);
    }
    .option:disabled {
      cursor: default;
    }
    .option:disabled:not(.chosen) {
      opacity: 0.6;
    }
    .num {
      flex: none;
      display: inline-grid;
      place-items: center;
      inline-size: 1.4rem;
      block-size: 1.4rem;
      border-radius: 999px;
      background: var(--muted);
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      font-weight: 600;
    }
    .option-text {
      display: grid;
      gap: 0.15rem;
      min-inline-size: 0;
    }
    .label {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 1.5);
      align-items: center;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .description {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
      overflow-wrap: anywhere;
    }
    .free {
      display: flex;
      gap: calc(var(--spacing) * 2);
    }
    .free input {
      flex: 1;
      min-inline-size: 0;
    }
    .hint {
      margin: 0;
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .answer {
      margin: 0;
      font-size: var(--text-sm);
    }
    .answer-text {
      display: block;
      margin-block-start: calc(var(--spacing) * 1);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  `,
})
export class QuestionCard {
  protected readonly t = t;
  readonly question = input.required<ChatQuestion>();
  /** "Job #12" when the card is in the main chat and should lead to the thread; otherwise `null`. */
  readonly jobLabel = input<string | null>(null);
  readonly openThread = output();

  private readonly api = inject(ApiClient);
  private readonly store = inject(ChatStore);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly maxLength = MESSAGE_MAX_LENGTH;
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly text = signal("");
  protected readonly statusLabel = questionStatusLabel;
  protected readonly reviewStatusLabel = reviewStatusLabel;
  protected readonly variant = statusVariant;

  /** Answering only works while the question is open and the server supplies its ID. */
  protected readonly open = computed(() => this.question().status === "pending" && this.question().id !== undefined);

  protected readonly chosenLabel = computed(() => {
    const question = this.question();
    return question.choice === null ? undefined : question.options[question.choice]?.label;
  });

  protected setText(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.text.set(event.target.value);
    }
  }

  /** Choose an option; whatever is already in the text field goes along as an addition. */
  protected choose(index: number): void {
    const text = this.text().trim();
    this.send(text === "" ? { choice: index } : { choice: index, text });
  }

  protected sendText(): void {
    const text = this.text().trim();
    if (text !== "") {
      this.send({ text });
    }
  }

  private send(request: AnswerQuestionRequestInput): void {
    const questionId = this.question().id;
    if (questionId === undefined || this.busy()) {
      return;
    }
    const { workspaceId, projectId } = this.store.projectScope;
    this.busy.set(true);
    this.error.set(null);
    this.api
      .answerQuestion(workspaceId, projectId, questionId, request)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.text.set("");
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("chat.question.sendFailed")));
        },
      });
  }
}
