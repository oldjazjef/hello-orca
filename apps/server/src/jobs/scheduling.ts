import { type AgentLoginStatus, type HostCapability, LOGIN_PROVIDER_LABELS, type LoginProvider, loginProviderOfCapability, type RunnerPolicy } from "@orca/protocol";

/** A running runner as the scheduling needs it for a decision. */
export interface SchedulingRunner {
  readonly id: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly ownerUserId: string;
  readonly ownerName: string;
  readonly policy: RunnerPolicy;
  readonly capabilities: readonly HostCapability[];
  /** Sign-in status of the CLIs on the host; `null` if the host reports none (older host). */
  readonly logins?: readonly AgentLoginStatus[] | null;
}

/** Has the login for the capability on the runner's host expired (rejected by the provider)? */
export function loginExpired(runner: Pick<SchedulingRunner, "logins">, capability: string): boolean {
  const provider = loginProviderOfCapability(capability);
  return provider !== undefined && (runner.logins ?? []).some((login) => login.provider === provider && login.state === "expired");
}

/**
 * Does a job wait only because the matching hosts are signed out? Then the reason and the host where someone has to
 * sign in (preferably one whose policy allows the creator). `undefined` if it is due to something else.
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
    reason: `Waiting for sign-in: ${LOGIN_PROVIDER_LABELS[provider]} on host ${host.hostName}`,
    waiting: { hostId: host.hostId, hostName: host.hostName, provider },
  };
}

export function hostHasCapability(runner: Pick<SchedulingRunner, "capabilities">, capability: string): boolean {
  return runner.capabilities.some((candidate) => candidate.name === capability);
}

/**
 * FR-RUN-05: `own_only` allows only the runner's owner, `everyone` any project member (the creator is
 * always a member). `approval` is not supported yet and allows nobody for now.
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
 * The reason why a job stays in the queue (FR-JOB-04), in English. `capable`: runners with a matching capability;
 * `allowed`: of those, the ones whose policy allows the creator.
 */
export function reasonFor(capability: string, capable: readonly SchedulingRunner[], allowed: readonly SchedulingRunner[]): string {
  if (capable.length === 0) {
    return `No runner with capability ${capability} available.`;
  }
  if (allowed.length === 0) {
    return capable.some((runner) => runner.policy === "approval")
      ? "Approval by the owner required (not supported yet)."
      : `No runner with capability ${capability} available that belongs to the creator (policy "own jobs only").`;
  }
  return `All runners with capability ${capability} are busy.`;
}

/** Display name of a CLI capability in messages. */
export function capabilityLabel(capability: string): string {
  switch (capability) {
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    default:
      return capability;
  }
}

/** Active usage limits: key from `usageLimitKey`, value is the reset time. */
export type ActiveUsageLimits = ReadonlyMap<string, Date>;

export function usageLimitKey(hostId: string, capability: string): string {
  return `${hostId}\0${capability}`;
}

/** The reason why a job waits for usage allowance; `until` is already given as a time ("15:04 UTC"). */
export function usageLimitReason(capability: string, until: string): string {
  return `Waiting for usage allowance (${capabilityLabel(capability)}) until approx. ${until}`;
}

/**
 * Splits the allowed runners by the usage limit of their host for the job's capability. `usable` are the runners without an
 * active limit; `resetsAt` is, if there is none (but allowed runners), the earliest time at which one becomes
 * free again.
 */
export function splitByUsageLimit<T extends Pick<SchedulingRunner, "hostId">>(
  allowed: readonly T[],
  capability: string,
  limits: ActiveUsageLimits,
): { readonly usable: readonly T[]; readonly resetsAt: Date | undefined } {
  const usable = allowed.filter((runner) => !limits.has(usageLimitKey(runner.hostId, capability)));
  if (usable.length > 0 || allowed.length === 0) {
    return { usable, resetsAt: undefined };
  }
  let earliest: Date | undefined;
  for (const runner of allowed) {
    const resetsAt = limits.get(usageLimitKey(runner.hostId, capability));
    if (resetsAt !== undefined && (earliest === undefined || resetsAt.getTime() < earliest.getTime())) {
      earliest = resetsAt;
    }
  }
  return { usable, resetsAt: earliest };
}
