import { type AgentLoginStatus, type HostCapability, LOGIN_PROVIDER_LABELS, type LoginProvider, loginProviderOfCapability, type RunnerPolicy } from "@orca/protocol";

/** Ein laufender Runner, wie ihn das Scheduling für eine Entscheidung braucht. */
export interface SchedulingRunner {
  readonly id: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly ownerUserId: string;
  readonly ownerName: string;
  readonly policy: RunnerPolicy;
  readonly capabilities: readonly HostCapability[];
  /** Anmeldestatus der CLIs auf dem Host; `null`, wenn der Host keinen meldet (älterer Host). */
  readonly logins?: readonly AgentLoginStatus[] | null;
}

/** Ist der Login für die Capability auf dem Host des Runners abgelaufen (vom Anbieter abgewiesen)? */
export function loginExpired(runner: Pick<SchedulingRunner, "logins">, capability: string): boolean {
  const provider = loginProviderOfCapability(capability);
  return provider !== undefined && (runner.logins ?? []).some((login) => login.provider === provider && login.state === "expired");
}

/**
 * Wartet ein Job nur deshalb, weil die passenden Hosts abgemeldet sind? Dann der Grund und der Host, auf dem sich jemand
 * anmelden muss (bevorzugt einer, dessen Policy den Ersteller zulässt). `undefined`, wenn es an etwas anderem liegt.
 */
export function loginBlock(
  capability: string,
  capable: readonly SchedulingRunner[],
  signedIn: readonly SchedulingRunner[],
  creatorUserId: string | null,
): { readonly reason: string; readonly waiting: { readonly hostId: string; readonly hostName: string; readonly provider: LoginProvider } } | undefined {
  const provider = loginProviderOfCapability(capability);
  if (provider === undefined || capable.length === 0 || signedIn.some((runner) => policyAllows(runner, creatorUserId))) {
    return undefined;
  }
  const expired = capable.filter((runner) => loginExpired(runner, capability));
  const host = expired.find((runner) => policyAllows(runner, creatorUserId)) ?? expired[0];
  if (host === undefined) {
    return undefined;
  }
  return {
    reason: `Wartet auf Anmeldung: ${LOGIN_PROVIDER_LABELS[provider]} auf Host ${host.hostName}`,
    waiting: { hostId: host.hostId, hostName: host.hostName, provider },
  };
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
