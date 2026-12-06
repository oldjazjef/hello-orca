import type { HostCapability, RunnerPolicy } from "@orca/protocol";

/** Ein laufender Runner, wie ihn das Scheduling für eine Entscheidung braucht. */
export interface SchedulingRunner {
  readonly id: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly ownerUserId: string;
  readonly ownerName: string;
  readonly policy: RunnerPolicy;
  readonly capabilities: readonly HostCapability[];
}

export function hostHasCapability(runner: Pick<SchedulingRunner, "capabilities">, capability: string): boolean {
  return runner.capabilities.some((candidate) => candidate.name === capability);
}

/**
 * FR-RUN-05: `own_only` erlaubt nur den Besitzer des Runners, `everyone` jedem Projektmitglied (der Ersteller ist
 * immer Mitglied). `approval` ist noch nicht unterstützt und erlaubt vorerst niemandem.
 */
export function policyAllows(runner: Pick<SchedulingRunner, "policy" | "ownerUserId">, creatorUserId: string | null): boolean {
  switch (runner.policy) {
    case "everyone":
      return true;
    case "own_only":
      return creatorUserId !== null && creatorUserId === runner.ownerUserId;
    case "approval":
      return false;
  }
}

/**
 * Der Grund, warum ein Job in der Queue bleibt (FR-JOB-04), auf Deutsch. `capable`: Runner mit passender Capability;
 * `allowed`: davon die, deren Policy den Ersteller zulässt.
 */
export function reasonFor(capability: string, capable: readonly SchedulingRunner[], allowed: readonly SchedulingRunner[]): string {
  if (capable.length === 0) {
    return `Kein Runner mit Capability ${capability} verfügbar.`;
  }
  if (allowed.length === 0) {
    return capable.some((runner) => runner.policy === "approval")
      ? "Freigabe durch Besitzer nötig (noch nicht unterstützt)."
      : `Kein Runner mit Capability ${capability} verfügbar, der dem Ersteller gehört (Policy „nur eigene Jobs“).`;
  }
  return `Alle Runner mit Capability ${capability} sind ausgelastet.`;
}
