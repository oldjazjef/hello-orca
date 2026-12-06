import type { AssignJobMessage, CancelJobMessage, JobReportMessage } from "@orca/protocol";

/** Nimmt Nachrichten zu einem Job entgegen (Status, Ausgabe, Ergebnis); der Client sendet oder puffert sie. */
export type JobSender = (message: JobReportMessage) => void;

/**
 * Führt Jobs auf diesem Host aus (FR-JOB-05/06). Der Client reicht `assignJob` und `cancelJob` an diese Schnittstelle
 * weiter. `assign` kehrt zurück, sobald der Job angenommen ist; die Ausführung läuft im Hintergrund und meldet sich über
 * `send`. So blockiert ein langer Job nicht die Verarbeitung von `cancelJob`.
 */
export interface JobExecutor {
  /** Der Server hat den Job diesem Runner zugewiesen. */
  assign(job: AssignJobMessage, send: JobSender): Promise<void>;
  /** Der Server verlangt den Abbruch (FR-JOB-08). */
  cancel(job: CancelJobMessage): Promise<void>;
}

export const EXECUTION_NOT_IMPLEMENTED_MESSAGE = "Ausführung folgt in einem späteren Schritt";

/**
 * Platzhalter ohne echte Ausführung: meldet `running` und danach `failed` mit einem verständlichen Grund. Abbrechen ist
 * ein No-op. Der Host verwendet ihn nur, wenn kein Executor übergeben wird (Tests); im Betrieb ist es `DockerJobExecutor`.
 */
export class JobExecutorStub implements JobExecutor {
  assign(job: AssignJobMessage, send: JobSender): Promise<void> {
    send({ type: "jobStatus", jobId: job.jobId, status: "running" });
    send({ type: "jobStatus", jobId: job.jobId, status: "failed", error: EXECUTION_NOT_IMPLEMENTED_MESSAGE });
    return Promise.resolve();
  }

  cancel(): Promise<void> {
    return Promise.resolve();
  }
}
