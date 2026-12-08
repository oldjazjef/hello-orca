import { z } from "zod";
import { OptionalAgentModel } from "./models.js";
import { ChangeSetStatus } from "./change-sets.js";
import { JobStatus } from "./host.js";
import { PlanTaskInput, planGraphProblem } from "./plan-tools.js";
import { HANDLE_PATTERN, IsoTimestamp } from "./workspaces.js";

// Koordinator-Pläne (FR-KOOR-02..05): Ansicht eines Plans im Chat, Bearbeitung vor der Freigabe, Einstellungen des
// Projekts und das Umverteilen eines wartenden Jobs. Die Werkzeug-Schemas (`propose_plan`, `request_job`) stehen in
// `plan-tools.ts`, damit der Wire-Teil ohne Zyklus eingebunden werden kann.

export * from "./plan-tools.js";

/** Zustand eines Plans (FR-KOOR-03): `proposed` wartet auf Freigabe; `executing` läuft; `done`/`failed` am Ende. */
export const PlanStatus = z.enum(["proposed", "approved", "rejected", "executing", "done", "failed"]);
export type PlanStatus = z.infer<typeof PlanStatus>;

/** Eine Teilaufgabe mit dem Stand ihres Jobs (live, FR-KOOR-05). `jobId` ist `null`, solange der Plan nicht läuft. */
export const PlanTaskView = z.object({
  key: z.string(),
  target: z.string(),
  /** Anzeigename des Teams bzw. Agents zum Zeitpunkt des Vorschlags. */
  targetName: z.string(),
  instruction: z.string(),
  repositories: z.array(z.string()),
  dependsOn: z.array(z.string()),
  jobId: z.uuid().nullable(),
  jobNumber: z.number().int().min(1).nullable(),
  jobStatus: JobStatus.nullable(),
  /** Stand des Change Sets des Jobs (z. B. `conflict`); `null` ohne Change Set. */
  changeSetStatus: ChangeSetStatus.nullable(),
  /** Grund, warum der Job in der Queue wartet (z. B. „Wartet auf #3“). */
  queueReason: z.string().nullable(),
});
export type PlanTaskView = z.infer<typeof PlanTaskView>;

/** Ein Plan mit allen Teilaufgaben; `canEdit` und `canApprove` sagen dem Web, was der Benutzer tun darf. */
export const Plan = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  coordinatorJobId: z.uuid(),
  coordinatorJobNumber: z.number().int().min(1),
  /** Die Nachricht des Plans im Thread des Koordinators. */
  messageId: z.uuid().nullable(),
  status: PlanStatus,
  summary: z.string(),
  requestedByName: z.string().nullable(),
  approvedByName: z.string().nullable(),
  approvedAt: IsoTimestamp.nullable(),
  /** Geschlossen vom Koordinator (`close_plan`), weil die Arbeit anders erledigt oder überholt ist. */
  closedAt: IsoTimestamp.nullable(),
  closeReason: z.string().nullable(),
  createdAt: IsoTimestamp,
  tasks: z.array(PlanTaskView),
  canEdit: z.boolean(),
  canApprove: z.boolean(),
});
export type Plan = z.infer<typeof Plan>;

/** Bearbeitung eines Plans vor der Freigabe (FR-KOOR-04): die Teilaufgaben, die bleiben sollen, komplett. */
export const EditPlanRequest = z
  .object({
    tasks: z.array(PlanTaskInput).min(1, { error: "Ein Plan braucht mindestens eine Teilaufgabe." }).max(20, { error: "Höchstens 20 Teilaufgaben erlaubt." }),
  })
  .superRefine((request, context) => {
    const problem = planGraphProblem(request.tasks);
    if (problem !== undefined) {
      context.addIssue({ code: "custom", message: problem, path: ["tasks"] });
    }
  });
export type EditPlanRequest = z.infer<typeof EditPlanRequest>;

/** Einstellungen des Koordinators pro Projekt (FR-KOOR-01/03): Freigabepflicht und der bearbeitbare Prompt. */
export const CoordinatorSettings = z.object({
  planApprovalRequired: z.boolean(),
  /** Wie viele Jobs des Projekts pro Runner gleichzeitig laufen dürfen. */
  maxParallelJobs: z.number().int().min(1).max(8),
  /** Prompt des Koordinator-Agents (Rolle); die Teams des Projekts kommen automatisch dazu. */
  prompt: z.string().max(30_000),
  /** Handle des Koordinators, z. B. `koordinator`. */
  handle: z.string().regex(HANDLE_PATTERN),
  /** Capability des Koordinators (bestimmt die CLI und damit die Modellvorschläge). */
  capability: z.string(),
  /** Modell des Koordinators; `null` = Standard der CLI. */
  model: z.string().nullable(),
});
export type CoordinatorSettings = z.infer<typeof CoordinatorSettings>;

export const UpdateCoordinatorSettingsRequest = z.object({
  planApprovalRequired: z.boolean(),
  maxParallelJobs: z.number().int({ error: "Ganze Zahl erforderlich." }).min(1, { error: "Mindestens 1 Job." }).max(8, { error: "Höchstens 8 Jobs." }),
  prompt: z.string().trim().max(30_000, { error: "Höchstens 30000 Zeichen erlaubt." }),
  /** Modell des Koordinators; leer oder fehlend = Standard der CLI. */
  model: OptionalAgentModel,
});
export type UpdateCoordinatorSettingsRequest = z.infer<typeof UpdateCoordinatorSettingsRequest>;

/** Umverteilen eines wartenden Jobs auf ein anderes Team oder einen anderen Agent (FR-KOOR-04). */
export const RetargetJobRequest = z.object({
  target: z.string().trim().toLowerCase().regex(HANDLE_PATTERN, { error: "Ungültiges Handle." }),
});
export type RetargetJobRequest = z.infer<typeof RetargetJobRequest>;
