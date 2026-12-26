import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { Observable } from "rxjs";
import { type EditPlanRequest, EditPlanRequest as EditPlanSchema, HANDLE_PATTERN, MESSAGE_MAX_LENGTH, PLAN_MAX_TASKS, type Plan, type PlanStatus, type PlanTaskView } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { ChatStore } from "./chat-store";
import { Pill, type PillVariant } from "../ui/pill";
import { jobStatusDisplay } from "./job-labels";
import { splitInstruction } from "./markdown";
import { MentionField } from "./mention-field";
import { RichText } from "./rich-text";

/** A subtask in edit mode (before approval, FR-KOOR-04). */
export interface PlanDraftTask {
  readonly key: string;
  readonly target: string;
  readonly instruction: string;
  readonly repositories: readonly string[];
  readonly dependsOn: readonly string[];
}

/** Label of the plan state in the active language (FR-KOOR-03). */
export function planStatusLabel(status: PlanStatus): string {
  switch (status) {
    case "proposed":
      return t("chat.plan.status.proposed");
    case "approved":
      return t("chat.plan.status.approved");
    case "rejected":
      return t("chat.plan.status.rejected");
    case "executing":
      return t("chat.plan.status.executing");
    case "done":
      return t("chat.plan.status.done");
    case "failed":
      return t("chat.plan.status.failed");
  }
}

/** Colour of a plan's status display. */
export function planStatusVariant(status: PlanStatus): PillVariant {
  switch (status) {
    case "proposed":
      return "purple";
    case "approved":
    case "executing":
      return "warning";
    case "done":
      return "success";
    case "rejected":
    case "failed":
      return "danger";
  }
}

/** What a subtask is doing right now: without a job not started yet, otherwise the job's status with the reason for waiting. */
export function taskStatusText(task: Pick<PlanTaskView, "jobNumber" | "jobStatus" | "changeSetStatus" | "queueReason">): string {
  if (task.jobStatus === null || task.jobNumber === null) {
    return t("chat.plan.notStarted");
  }
  const label = t("chat.plan.jobStatus", { number: task.jobNumber, status: jobStatusDisplay({ status: task.jobStatus, changeSetStatus: task.changeSetStatus }).label });
  return task.jobStatus === "queued" && task.queueReason !== null ? t("chat.plan.jobStatusReason", { label, reason: task.queueReason }) : label;
}

/** The edit draft of a plan: all subtasks with their fields. */
export function draftFromPlan(plan: Pick<Plan, "tasks">): PlanDraftTask[] {
  return plan.tasks.map((task) => ({ key: task.key, target: task.target, instruction: task.instruction, repositories: task.repositories, dependsOn: task.dependsOn }));
}

/** Removes a subtask and takes its key out of the other tasks' dependencies (FR-KOOR-04). */
export function removeDraftTask(tasks: readonly PlanDraftTask[], key: string): PlanDraftTask[] {
  return tasks
    .filter((task) => task.key !== key)
    .map((task) => ({ ...task, dependsOn: task.dependsOn.filter((dependency) => dependency !== key) }));
}

/**
 * Problem in the structure of the draft (duplicate keys, self-reference, unknown dependency, cycle), worded in the
 * active language; `undefined` if it is fine. Mirrors `planGraphProblem` of the protocol, whose texts are English only.
 */
function graphProblem(tasks: readonly PlanDraftTask[]): string | undefined {
  const keys = new Set<string>();
  for (const task of tasks) {
    if (keys.has(task.key)) {
      return t("chat.plan.errors.duplicateKey", { key: task.key });
    }
    keys.add(task.key);
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.key) {
        return t("chat.plan.errors.selfDependency", { key: task.key });
      }
      if (!keys.has(dependency)) {
        return t("chat.plan.errors.unknownDependency", { key: task.key, dependency });
      }
    }
  }
  // Kahn: the tasks on a cycle remain.
  const remaining = new Map(tasks.map((task) => [task.key, new Set(task.dependsOn)]));
  let progress = true;
  while (progress) {
    progress = false;
    for (const [key, dependencies] of remaining) {
      if (dependencies.size === 0) {
        remaining.delete(key);
        for (const other of remaining.values()) {
          other.delete(key);
        }
        progress = true;
      }
    }
  }
  const cyclic = [...remaining.keys()][0];
  return cyclic === undefined ? undefined : t("chat.plan.errors.cycle", { key: cyclic });
}

/** Checks the draft like the server (schemas from the protocol, messages in the active language); returns the request or the message. */
export function draftRequest(tasks: readonly PlanDraftTask[]): { readonly ok: true; readonly request: EditPlanRequest } | { readonly ok: false; readonly error: string } {
  if (tasks.length === 0) {
    return { ok: false, error: t("chat.plan.errors.empty") };
  }
  if (tasks.length > PLAN_MAX_TASKS) {
    return { ok: false, error: t("chat.plan.errors.tooMany", { max: PLAN_MAX_TASKS }) };
  }
  for (const task of tasks) {
    if (!HANDLE_PATTERN.test(task.target.trim().toLowerCase())) {
      return { ok: false, error: t("chat.plan.errors.invalidHandle") };
    }
    const instruction = task.instruction.trim();
    if (instruction === "") {
      return { ok: false, error: t("chat.plan.errors.taskEmpty") };
    }
    if (instruction.length > MESSAGE_MAX_LENGTH) {
      return { ok: false, error: t("chat.plan.errors.taskTooLong", { max: MESSAGE_MAX_LENGTH }) };
    }
  }
  const problem = graphProblem(tasks);
  if (problem !== undefined) {
    return { ok: false, error: problem };
  }
  const parsed = EditPlanSchema.safeParse({ tasks: tasks.map((task) => ({ ...task, repositories: [...task.repositories], dependsOn: [...task.dependsOn] })) });
  if (!parsed.success) {
    return { ok: false, error: t("chat.plan.errors.invalid") };
  }
  return { ok: true, request: parsed.data };
}

/** The value of an input field; empty without a field. */
function eventValue(event: Event): string {
  return event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement ? event.target.value : "";
}

/**
 * A coordinator plan in the chat (FR-KOOR-03/04/05): summary, subtasks with target and dependencies, the live state of
 * each job, approval and rejection, and the edit mode before approval. The server checks all permissions.
 */
@Component({
  selector: "orca-plan-card",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MentionField, Pill, RichText],
  template: `
    @if (plan(); as current) {
      <section class="plan" data-testid="plan-card" [attr.data-status]="current.status" [attr.aria-label]="t('chat.plan.ariaLabel')">
        <header class="plan-header">
          <strong>{{ t("chat.plan.title") }}</strong>
          <orca-pill [variant]="statusVariant(current)" data-testid="plan-status">{{ statusLabel(current) }}</orca-pill>
        </header>
        <orca-rich-text class="summary" [text]="current.summary" [maxLines]="12" data-testid="plan-summary" />
        <p class="hint">
          {{ t("chat.plan.requestedBy", { name: current.requestedByName ?? t("chat.plan.aMember") }) }}
          @if (current.approvedByName !== null) {
            · {{ t("chat.plan.approvedBy", { name: current.approvedByName }) }}
          }
        </p>
        @if (current.startAfter.length > 0) {
          <p class="hint" data-testid="plan-start-after">{{ t("chat.plan.startsAfter", { jobs: jobList(current.startAfter) }) }}</p>
        }
        @if (current.closedAt !== null) {
          <p class="hint" data-testid="plan-closed">{{ current.closeReason === null ? t("chat.plan.closed") : t("chat.plan.closedWithReason", { reason: current.closeReason }) }}</p>
        }

        @if (editing()) {
          <ol class="tasks" data-testid="plan-draft">
            @for (task of draft(); track task.key) {
              <li class="task task--edit" data-testid="draft-task" [attr.data-key]="task.key">
                <strong>{{ task.key }}</strong>
                <label [attr.for]="'plan-target-' + task.key">{{ t("chat.plan.targetHandle") }}</label>
                <input [id]="'plan-target-' + task.key" [value]="task.target" (input)="setTarget(task.key, $event)" data-testid="draft-target" />
                <label [attr.for]="'plan-instruction-' + task.key">{{ t("chat.plan.task") }}</label>
                <textarea [id]="'plan-instruction-' + task.key" rows="2" [orcaMentions]="scope()" [value]="task.instruction" (input)="setInstruction(task.key, $event)" data-testid="draft-instruction"></textarea>
                <button type="button" (click)="removeTask(task.key)" data-testid="remove-task">{{ t("chat.plan.removeSubtask") }}</button>
              </li>
            }
          </ol>
        } @else {
          <ol class="tasks" data-testid="plan-tasks">
            @for (task of current.tasks; track task.key) {
              <li class="task" data-testid="plan-task" [attr.data-key]="task.key">
                <span class="num" aria-hidden="true">{{ $index + 1 }}</span>
                <div class="task-text">
                  @let parts = split(task.instruction);
                  <p class="instruction"><span class="key">{{ task.key }}</span> <strong class="task-title">{{ parts.title }}</strong></p>
                  @if (parts.rest !== "") {
                    <details class="task-details" data-testid="task-details">
                      <summary>{{ t("chat.plan.details") }}</summary>
                      <orca-rich-text [text]="parts.rest" />
                    </details>
                  }
                  @if (task.dependsOn.length > 0 || task.repositories.length > 0) {
                    <p class="hint">
                      @if (task.dependsOn.length > 0) {
                        {{ t("chat.plan.after", { keys: task.dependsOn.join(", ") }) }}
                      }
                      @if (task.dependsOn.length > 0 && task.repositories.length > 0) {
                        ·
                      }
                      @if (task.repositories.length > 0) {
                        {{ t("chat.plan.repositories", { repositories: task.repositories.join(", ") }) }}
                      }
                    </p>
                  }
                  <p class="task-status" data-testid="task-status">{{ taskStatus(task) }}</p>
                </div>
                <span class="mention" [attr.title]="task.targetName">&#64;{{ task.target }}</span>
              </li>
            }
          </ol>
        }

        <div class="actions">
          @if (current.canEdit && !editing()) {
            <button type="button" (click)="startEdit()" data-testid="edit-plan">{{ t("chat.plan.edit") }}</button>
          }
          @if (current.canApprove && !editing()) {
            <button type="button" (click)="reject()" [disabled]="busy()" data-testid="reject-plan">{{ t("chat.plan.reject") }}</button>
            <button type="button" class="btn btn-primary" (click)="approve()" [disabled]="busy()" data-testid="approve-plan">{{ t("chat.plan.approve") }}</button>
          }
          @if (editing()) {
            <button type="button" (click)="cancelEdit()" data-testid="cancel-edit">{{ t("chat.plan.cancel") }}</button>
            <button type="button" class="btn btn-primary" (click)="saveEdit()" [disabled]="busy()" data-testid="save-plan">{{ t("chat.plan.saveChanges") }}</button>
          }
        </div>
        @if (actionError(); as message) {
          <p class="field-error" role="alert" data-testid="plan-error">{{ message }}</p>
        }
      </section>
    } @else if (loadError(); as message) {
      <p class="field-error" role="alert" data-testid="plan-load-error">{{ message }}</p>
    }
  `,
  styles: `
    .plan {
      display: grid;
      gap: calc(var(--spacing) * 3);
      inline-size: min(100%, 36rem);
      margin-block-start: calc(var(--spacing) * 1);
      padding: calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      box-shadow: var(--shadow-xs);
    }
    .plan-header {
      display: flex;
      gap: calc(var(--spacing) * 2);
      align-items: center;
    }
    .summary {
      inline-size: 100%;
    }
    .tasks {
      list-style: none;
      margin: 0;
      padding: 0;
      border-block-start: var(--border-width) solid var(--border);
    }
    .task {
      display: flex;
      gap: calc(var(--spacing) * 3);
      align-items: flex-start;
      padding-block: calc(var(--spacing) * 2.5);
      border-block-end: var(--border-width) solid var(--border);
    }
    .task--edit {
      display: grid;
    }
    .num {
      color: var(--muted-foreground);
      min-inline-size: 1rem;
    }
    .task-text {
      flex: 1;
      min-inline-size: 0;
    }
    .key {
      margin-inline-end: calc(var(--spacing) * 1);
      font-weight: 600;
    }
    .instruction {
      overflow-wrap: anywhere;
    }
    .task-details {
      font-size: var(--text-sm);
    }
    .task-details summary {
      inline-size: fit-content;
      color: var(--muted-foreground);
      cursor: pointer;
    }
    .task-details[open] summary {
      margin-block-end: calc(var(--spacing) * 1.5);
    }
    .task-status {
      font-size: var(--text-xs);
      color: var(--muted-foreground);
    }
    .mention {
      flex: none;
      padding: 0 0.3rem;
      border-radius: calc(var(--radius) / 2);
      background: var(--accent);
      color: var(--accent-foreground);
      font-weight: 500;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: calc(var(--spacing) * 2);
    }
    .actions:empty {
      display: none;
    }
  `,
})
export class PlanCard {
  protected readonly t = t;
  /** Title (first line or first sentence) and rest of a task. */
  protected split(instruction: string): { readonly title: string; readonly rest: string } {
    return splitInstruction(instruction);
  }

  readonly planId = input.required<string>();

  private readonly api = inject(ApiClient);
  private readonly store = inject(ChatStore);
  /** Project of the plan for the `@` suggestions (one object per plan, so that the binding stays stable). */
  protected readonly scope = computed(() => {
    this.planId();
    return this.store.projectScope;
  });
  private readonly destroyRef = inject(DestroyRef);

  protected readonly plan = signal<Plan | undefined>(undefined);
  protected readonly loadError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly editing = signal(false);
  protected readonly draft = signal<readonly PlanDraftTask[]>([]);

  constructor() {
    // Reloads the plan when the key changes (new plan) or the chat reports something (jobs, messages).
    effect(() => {
      const planId = this.planId();
      this.store.planRefresh();
      untracked(() => {
        this.load(planId);
      });
    });
  }

  protected statusLabel(plan: Pick<Plan, "status" | "closedAt">): string {
    return plan.closedAt === null ? planStatusLabel(plan.status) : t("chat.plan.status.closed");
  }

  protected statusVariant(plan: Pick<Plan, "status" | "closedAt">): PillVariant {
    return plan.closedAt === null ? planStatusVariant(plan.status) : "neutral";
  }

  protected jobList(numbers: readonly number[]): string {
    return numbers.map((number) => `#${String(number)}`).join(", ");
  }

  protected taskStatus(task: PlanTaskView): string {
    return taskStatusText(task);
  }

  protected approve(): void {
    this.act((scope) => this.api.approvePlan(scope.workspaceId, scope.projectId, this.planId()), t("chat.plan.approveFailed"));
  }

  protected reject(): void {
    this.act((scope) => this.api.rejectPlan(scope.workspaceId, scope.projectId, this.planId()), t("chat.plan.rejectFailed"));
  }

  protected startEdit(): void {
    const current = this.plan();
    if (current === undefined) {
      return;
    }
    this.actionError.set(null);
    this.draft.set(draftFromPlan(current));
    this.editing.set(true);
  }

  protected cancelEdit(): void {
    this.editing.set(false);
    this.actionError.set(null);
  }

  protected removeTask(key: string): void {
    this.draft.set(removeDraftTask(this.draft(), key));
  }

  protected setTarget(key: string, event: Event): void {
    const value = eventValue(event);
    this.draft.set(this.draft().map((task) => (task.key === key ? { ...task, target: value } : task)));
  }

  protected setInstruction(key: string, event: Event): void {
    const value = eventValue(event);
    this.draft.set(this.draft().map((task) => (task.key === key ? { ...task, instruction: value } : task)));
  }

  protected saveEdit(): void {
    const checked = draftRequest(this.draft());
    if (!checked.ok) {
      this.actionError.set(checked.error);
      return;
    }
    const scope = this.store.projectScope;
    this.busy.set(true);
    this.actionError.set(null);
    this.api
      .editPlan(scope.workspaceId, scope.projectId, this.planId(), checked.request)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.busy.set(false);
          this.plan.set(updated);
          this.editing.set(false);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.actionError.set(apiErrorMessage(error, t("chat.plan.saveFailed")));
        },
      });
  }

  private act(request: (scope: { readonly workspaceId: string; readonly projectId: string }) => Observable<Plan>, fallback: string): void {
    this.busy.set(true);
    this.actionError.set(null);
    request(this.store.projectScope)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (updated) => {
          this.busy.set(false);
          this.plan.set(updated);
          this.editing.set(false);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.actionError.set(apiErrorMessage(error, fallback));
        },
      });
  }

  private load(planId: string): void {
    const scope = this.store.projectScope;
    this.api
      .getPlan(scope.workspaceId, scope.projectId, planId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (plan) => {
          this.plan.set(plan);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("chat.plan.loadFailed")));
        },
      });
  }
}
