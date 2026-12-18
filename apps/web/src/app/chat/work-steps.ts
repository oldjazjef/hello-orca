import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from "@angular/core";
import { isActiveJobStatus, type Job } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { ChatStore } from "./chat-store";
import { jobStatusDisplay, jobTitle } from "./job-labels";
import { PlanCard } from "./plan-card";

/** How many steps the card shows before «Show all». */
export const VISIBLE_STEPS = 5;

/** The steps of a work: its sub-tasks, oldest first. */
export function workSteps(work: Job, subTasks: ReadonlyMap<string, readonly Job[]>): readonly Job[] {
  return [...(subTasks.get(work.id) ?? [])].sort((a, b) => a.number - b.number || a.attempt - b.attempt);
}

/** The plan of the work that waits for approval (the work's own or that of a coordinator sub-task); `null` without one. */
export function proposedPlanId(work: Job, steps: readonly Job[]): string | null {
  return [work, ...steps].find((job) => job.plan?.status === "proposed")?.plan?.id ?? null;
}

/**
 * State of a work while its steps are still going on, for the card's pill: «Waiting on you» if a step needs an
 * approval or an answer, «Running» if a step is working. `undefined` when the work's own state says it all.
 */
export function workState(work: Job, steps: readonly Job[]): { readonly label: string; readonly variant: "purple" | "warning" } | undefined {
  if (steps.some((step) => step.pendingDecision !== null || step.status === "waiting_for_input") || proposedPlanId(work, steps) !== null) {
    return { label: t("chat.work.waitingOnYou"), variant: "purple" };
  }
  if (!isActiveJobStatus(work.status) && steps.some((step) => isActiveJobStatus(step.status) && step.closedAt === null)) {
    return { label: t("chat.work.running"), variant: "warning" };
  }
  return undefined;
}

/**
 * Steps of a work on its card in the main channel: every sub-task (coordinator task, plan step, follow-up task, check)
 * as one line with its state, a plan that waits for approval, and «Approve and merge» where a change set waits for you.
 * A click on a step opens the work's thread with that step in focus.
 */
@Component({
  selector: "orca-work-steps",
  imports: [PlanCard],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (planId(); as plan) {
      <div class="plan" tabindex="-1" (click)="$event.stopPropagation()" (keydown.enter)="$event.stopPropagation()">
        <orca-plan-card [planId]="plan" />
      </div>
    }
    @if (steps().length > 0) {
      <ol class="steps" [attr.aria-label]="t('chat.work.steps')" data-testid="work-steps">
        @if (hidden() > 0) {
          <li>
            <button type="button" class="more" (click)="$event.stopPropagation(); expanded.set(true)" data-testid="work-steps-more">
              {{ t("chat.work.more", { count: hidden() }) }}
            </button>
          </li>
        }
        @for (step of visible(); track step.id) {
          <li class="step" [attr.data-status]="step.status">
            <button type="button" class="step-open" (click)="$event.stopPropagation(); open.emit(step.threadRootMessageId)" data-testid="work-step">
              <span [class]="'dot dot--' + variant(step)" aria-hidden="true"></span>
              <span class="step-title">#{{ step.number }} {{ title(step) }}</span>
              <span class="step-meta">&#64;{{ step.agentHandle }} · {{ label(step) }}</span>
            </button>
            @if (needsApproval(step)) {
              <button
                type="button"
                class="btn btn-primary btn-sm"
                [disabled]="store.changeSetBusy()"
                (click)="$event.stopPropagation(); store.approveChangeSet(step)"
                data-testid="work-step-approve"
              >
                {{ t("chat.work.approve") }}
              </button>
            }
          </li>
        }
      </ol>
    }
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: calc(var(--spacing) * 2);
      justify-self: stretch;
      min-inline-size: 0;
    }
    .plan {
      cursor: auto;
    }
    .steps {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: calc(var(--spacing) * 0.5);
      margin: 0;
      padding: calc(var(--spacing) * 1.5) 0 0;
      border-block-start: var(--border-width) dashed var(--border);
      list-style: none;
    }
    .step {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 1) calc(var(--spacing) * 2);
    }
    .step-open {
      display: flex;
      flex: 1 1 16rem;
      flex-wrap: wrap;
      row-gap: 0;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      min-inline-size: 0;
      padding: calc(var(--spacing) * 1) calc(var(--spacing) * 1.5);
      margin-inline: calc(var(--spacing) * -1.5);
      border: 0;
      border-radius: var(--control-radius);
      background: transparent;
      color: var(--foreground);
      font: inherit;
      font-size: var(--text-sm);
      text-align: start;
      cursor: pointer;
    }
    .step-open:hover {
      background: var(--muted);
    }
    .step-title {
      flex: 1 1 10rem;
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .step-meta {
      flex: none;
      margin-inline-start: auto;
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    .dot {
      flex: none;
      inline-size: 0.5625rem;
      block-size: 0.5625rem;
      border-radius: 50%;
      background: var(--neutral-fg);
    }
    .dot--success {
      background: var(--success-fg);
    }
    .dot--warning {
      background: var(--dot-busy);
    }
    .dot--danger {
      background: var(--danger-fg);
    }
    .dot--info {
      background: var(--info-fg);
    }
    .dot--purple {
      background: var(--purple-fg);
    }
    .more {
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--primary);
      font: inherit;
      font-size: var(--text-xs);
      cursor: pointer;
    }
  `,
})
export class WorkSteps {
  protected readonly t = t;
  protected readonly store = inject(ChatStore);

  readonly work = input.required<Job>();
  /** Opens the thread at a step (root of the sub-task). */
  readonly open = output<string>();

  protected readonly expanded = signal(false);
  protected readonly steps = computed(() => workSteps(this.work(), this.store.subTasks()));
  protected readonly visible = computed(() => (this.expanded() ? this.steps() : this.steps().slice(-VISIBLE_STEPS)));
  protected readonly hidden = computed(() => this.steps().length - this.visible().length);
  protected readonly planId = computed(() => proposedPlanId(this.work(), this.steps()));

  protected title(job: Job): string {
    return jobTitle(job);
  }

  protected label(job: Job): string {
    return this.needsApproval(job) ? t("chat.work.approvalNeeded") : jobStatusDisplay(job).label;
  }

  protected variant(job: Job): string {
    return this.needsApproval(job) ? "purple" : jobStatusDisplay(job).variant;
  }

  protected needsApproval(job: Job): boolean {
    return job.pendingDecision === "approval";
  }
}
