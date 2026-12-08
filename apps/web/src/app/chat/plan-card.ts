import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { Observable } from "rxjs";
import { type EditPlanRequest, EditPlanRequest as EditPlanSchema, type Plan, type PlanStatus, type PlanTaskView } from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { ChatStore } from "./chat-store";
import { Pill, type PillVariant } from "../ui/pill";
import { jobStatusDisplay } from "./job-labels";
import { splitInstruction } from "./markdown";
import { RichText } from "./rich-text";

/** Eine Teilaufgabe im Bearbeitungsmodus (vor der Freigabe, FR-KOOR-04). */
export interface PlanDraftTask {
  readonly key: string;
  readonly target: string;
  readonly instruction: string;
  readonly repositories: readonly string[];
  readonly dependsOn: readonly string[];
}

/** Deutsche Bezeichnung des Plan-Zustands (FR-KOOR-03). */
export function planStatusLabel(status: PlanStatus): string {
  switch (status) {
    case "proposed":
      return "Wartet auf Freigabe";
    case "approved":
      return "Freigegeben";
    case "rejected":
      return "Abgelehnt";
    case "executing":
      return "Wird ausgeführt";
    case "done":
      return "Abgeschlossen";
    case "failed":
      return "Fehlgeschlagen";
  }
}

/** Farbe der Statusanzeige eines Plans. */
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

/** Was eine Teilaufgabe gerade tut: ohne Job noch nicht gestartet, sonst der Status des Jobs samt Grund der Wartezeit. */
export function taskStatusText(task: Pick<PlanTaskView, "jobNumber" | "jobStatus" | "changeSetStatus" | "queueReason">): string {
  if (task.jobStatus === null || task.jobNumber === null) {
    return "Noch nicht gestartet";
  }
  const label = `Job #${String(task.jobNumber)}: ${jobStatusDisplay({ status: task.jobStatus, changeSetStatus: task.changeSetStatus }).label}`;
  return task.jobStatus === "queued" && task.queueReason !== null ? `${label} (${task.queueReason})` : label;
}

/** Der Bearbeitungsentwurf eines Plans: alle Teilaufgaben mit ihren Feldern. */
export function draftFromPlan(plan: Pick<Plan, "tasks">): PlanDraftTask[] {
  return plan.tasks.map((task) => ({ key: task.key, target: task.target, instruction: task.instruction, repositories: task.repositories, dependsOn: task.dependsOn }));
}

/** Entfernt eine Teilaufgabe und nimmt ihren Schlüssel aus den Abhängigkeiten der übrigen (FR-KOOR-04). */
export function removeDraftTask(tasks: readonly PlanDraftTask[], key: string): PlanDraftTask[] {
  return tasks
    .filter((task) => task.key !== key)
    .map((task) => ({ ...task, dependsOn: task.dependsOn.filter((dependency) => dependency !== key) }));
}

/** Prüft den Entwurf wie der Server (Schemas aus dem Protokoll); liefert die Anfrage oder die Meldung. */
export function draftRequest(tasks: readonly PlanDraftTask[]): { readonly ok: true; readonly request: EditPlanRequest } | { readonly ok: false; readonly error: string } {
  const parsed = EditPlanSchema.safeParse({ tasks: tasks.map((task) => ({ ...task, repositories: [...task.repositories], dependsOn: [...task.dependsOn] })) });
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "Der Plan ist ungültig." };
  }
  return { ok: true, request: parsed.data };
}

/** Der Wert eines Eingabefeldes; ohne Feld leer. */
function eventValue(event: Event): string {
  return event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement ? event.target.value : "";
}

/**
 * Ein Plan des Koordinators im Chat (FR-KOOR-03/04/05): Zusammenfassung, Teilaufgaben mit Ziel und Abhängigkeiten, der Stand
 * jedes Jobs live, Freigabe und Ablehnung sowie der Bearbeitungsmodus vor der Freigabe. Der Server prüft alle Rechte.
 */
@Component({
  selector: "orca-plan-card",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Pill, RichText],
  template: `
    @if (plan(); as current) {
      <section class="plan" data-testid="plan-card" [attr.data-status]="current.status" aria-label="Plan des Koordinators">
        <header class="plan-header">
          <strong>Plan</strong>
          <orca-pill [variant]="statusVariant(current)" data-testid="plan-status">{{ statusLabel(current) }}</orca-pill>
        </header>
        <orca-rich-text class="summary" [text]="current.summary" [maxLines]="12" data-testid="plan-summary" />
        <p class="hint">
          Angefragt von {{ current.requestedByName ?? "einem Mitglied" }}
          @if (current.approvedByName !== null) {
            · freigegeben von {{ current.approvedByName }}
          }
        </p>
        @if (current.closedAt !== null) {
          <p class="hint" data-testid="plan-closed">Vom Koordinator geschlossen{{ current.closeReason === null ? "." : ": " + current.closeReason }}</p>
        }

        @if (editing()) {
          <ol class="tasks" data-testid="plan-draft">
            @for (task of draft(); track task.key) {
              <li class="task task--edit" data-testid="draft-task" [attr.data-key]="task.key">
                <strong>{{ task.key }}</strong>
                <label [attr.for]="'plan-target-' + task.key">Ziel-Handle</label>
                <input [id]="'plan-target-' + task.key" [value]="task.target" (input)="setTarget(task.key, $event)" data-testid="draft-target" />
                <label [attr.for]="'plan-instruction-' + task.key">Auftrag</label>
                <textarea [id]="'plan-instruction-' + task.key" rows="2" [value]="task.instruction" (input)="setInstruction(task.key, $event)" data-testid="draft-instruction"></textarea>
                <button type="button" (click)="removeTask(task.key)" data-testid="remove-task">Teilaufgabe entfernen</button>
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
                      <summary>Details</summary>
                      <orca-rich-text [text]="parts.rest" />
                    </details>
                  }
                  @if (task.dependsOn.length > 0 || task.repositories.length > 0) {
                    <p class="hint">
                      @if (task.dependsOn.length > 0) {
                        nach {{ task.dependsOn.join(", ") }}
                      }
                      @if (task.dependsOn.length > 0 && task.repositories.length > 0) {
                        ·
                      }
                      @if (task.repositories.length > 0) {
                        Repositories: {{ task.repositories.join(", ") }}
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
            <button type="button" (click)="startEdit()" data-testid="edit-plan">Anpassen</button>
          }
          @if (current.canApprove && !editing()) {
            <button type="button" (click)="reject()" [disabled]="busy()" data-testid="reject-plan">Ablehnen</button>
            <button type="button" class="btn btn-primary" (click)="approve()" [disabled]="busy()" data-testid="approve-plan">Freigeben</button>
          }
          @if (editing()) {
            <button type="button" (click)="cancelEdit()" data-testid="cancel-edit">Abbrechen</button>
            <button type="button" class="btn btn-primary" (click)="saveEdit()" [disabled]="busy()" data-testid="save-plan">Änderungen speichern</button>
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
  /** Titel (erste Zeile bzw. erster Satz) und Rest eines Auftrags. */
  protected split(instruction: string): { readonly title: string; readonly rest: string } {
    return splitInstruction(instruction);
  }

  readonly planId = input.required<string>();

  private readonly api = inject(ApiClient);
  private readonly store = inject(ChatStore);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly plan = signal<Plan | undefined>(undefined);
  protected readonly loadError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly editing = signal(false);
  protected readonly draft = signal<readonly PlanDraftTask[]>([]);

  constructor() {
    // Lädt den Plan neu, wenn sich die Schlüssel ändern (neuer Plan) oder der Chat etwas meldet (Jobs, Nachrichten).
    effect(() => {
      const planId = this.planId();
      this.store.planRefresh();
      untracked(() => {
        this.load(planId);
      });
    });
  }

  protected statusLabel(plan: Pick<Plan, "status" | "closedAt">): string {
    return plan.closedAt === null ? planStatusLabel(plan.status) : "Geschlossen";
  }

  protected statusVariant(plan: Pick<Plan, "status" | "closedAt">): PillVariant {
    return plan.closedAt === null ? planStatusVariant(plan.status) : "neutral";
  }

  protected taskStatus(task: PlanTaskView): string {
    return taskStatusText(task);
  }

  protected approve(): void {
    this.act((scope) => this.api.approvePlan(scope.workspaceId, scope.projectId, this.planId()), "Der Plan konnte nicht freigegeben werden.");
  }

  protected reject(): void {
    this.act((scope) => this.api.rejectPlan(scope.workspaceId, scope.projectId, this.planId()), "Der Plan konnte nicht abgelehnt werden.");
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
          this.actionError.set(apiErrorMessage(error, "Der Plan konnte nicht gespeichert werden."));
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
          this.loadError.set(apiErrorMessage(error, "Der Plan konnte nicht geladen werden."));
        },
      });
  }
}
