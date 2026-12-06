import type { AssignJobMessage, CancelJobMessage, JobStatusMessage } from "@orca/protocol";

/** Ein Statusbericht für den Server; der Client ergänzt den Nachrichtentyp `jobStatus` (FR-JOB-07). */
export type JobStatusReport = Omit<JobStatusMessage, "type">;

/**
 * Führt Jobs auf diesem Host aus (FR-JOB-05/06). Der Client reicht `assignJob` und `cancelJob` an diese Schnittstelle
 * weiter; `report` sendet einen Statusbericht an den Server.
 */
export interface JobExecutor {
  /** Der Server hat den Job diesem Runner zugewiesen. */
  assign(job: AssignJobMessage, report: (update: JobStatusReport) => void): Promise<void>;
  /** Der Server verlangt den Abbruch (FR-JOB-08). */
  cancel(job: CancelJobMessage): Promise<void>;
}

export const EXECUTION_NOT_IMPLEMENTED_MESSAGE = "Ausführung folgt in einem späteren Schritt";

/**
 * Platzhalter, bis die Ausführung im Runner umgesetzt ist (eigener Schritt): meldet `running` und danach `failed` mit
 * einem verständlichen Grund. Abbrechen ist ein No-op. Ersetzt wird er über `HostClientOptions.jobs`.
 */
export class JobExecutorStub implements JobExecutor {
  assign(job: AssignJobMessage, report: (update: JobStatusReport) => void): Promise<void> {
    report({ jobId: job.jobId, status: "running" });
    report({ jobId: job.jobId, status: "failed", error: EXECUTION_NOT_IMPLEMENTED_MESSAGE });
    return Promise.resolve();
  }

  cancel(): Promise<void> {
    return Promise.resolve();
  }
}
