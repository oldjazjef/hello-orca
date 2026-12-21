import type { AgentLoginStatus, Host, HostStatus, LoginState, Runner, RunnerPolicy, RunnerState } from "@orca/protocol";
import { formatDate, t } from "../i18n/i18n";

/** Labels are getters, so they are read in the active language each time and follow language changes. */
export const POLICY_LABELS: Record<RunnerPolicy, string> = {
  get own_only() {
    return t("host.policy.own_only");
  },
  get approval() {
    return t("host.policy.approval");
  },
  get everyone() {
    return t("host.policy.everyone");
  },
};

export const ALL_POLICIES: readonly RunnerPolicy[] = ["own_only", "approval", "everyone"];

export const RUNNER_STATE_LABELS: Record<RunnerState, string> = {
  get starting() {
    return t("host.runnerState.starting");
  },
  get running() {
    return t("host.runnerState.running");
  },
  get stopped() {
    return t("host.runnerState.stopped");
  },
  get failed() {
    return t("host.runnerState.failed");
  },
};

const STATUS_LABELS: Record<HostStatus, string> = {
  get online() {
    return t("host.status.online");
  },
  get offline() {
    return t("host.status.offline");
  },
  get paused() {
    return t("host.status.paused");
  },
};

/** Status display (FR-HOST-04): online, offline, paused or at capacity (all runner slots taken). */
export function hostStatusLabel(host: Pick<Host, "status" | "activeRunners" | "maxRunners">): string {
  if (host.status === "online" && host.activeRunners >= host.maxRunners) {
    return t("host.status.busy");
  }
  return STATUS_LABELS[host.status];
}

/** Hosts on which the user can start a runner now: their own, online, with a free slot. */
export function startableHosts(hosts: readonly Host[], userId: string | undefined): Host[] {
  return hosts.filter((host) => host.ownerId === userId && host.status === "online" && host.activeRunners < host.maxRunners);
}

export function isActiveRunner(runner: Pick<Runner, "state">): boolean {
  return runner.state === "starting" || runner.state === "running";
}

/** Puts a new runner first in the list; like in the server's list, it replaces the ended ones of its host. */
export function withNewRunner(runners: readonly Runner[], added: Runner): Runner[] {
  return [added, ...runners.filter((runner) => runner.id !== added.id && (runner.hostId !== added.hostId || isActiveRunner(runner)))];
}

export function capabilityText(host: Pick<Host, "capabilities">): string {
  return host.capabilities.length === 0
    ? "–"
    : host.capabilities.map((capability) => (capability.version === undefined ? capability.name : `${capability.name} ${capability.version}`)).join(", ");
}

/** Display of the sign-in status of a CLI on a host. */
export const LOGIN_STATE_LABELS: Record<LoginState, string> = {
  get ok() {
    return t("host.loginState.ok");
  },
  get expiring() {
    return t("host.loginState.expiring");
  },
  get expired() {
    return t("host.loginState.expired");
  },
  get missing() {
    return t("host.loginState.missing");
  },
};

export const LOGIN_STATE_VARIANTS: Record<LoginState, "success" | "warning" | "danger" | "neutral"> = {
  ok: "success",
  expiring: "warning",
  expired: "danger",
  missing: "neutral",
};

/** Where the runner takes the login from, in words. */
export function loginSourceText(login: Pick<AgentLoginStatus, "source" | "account" | "expiresAt">): string {
  switch (login.source) {
    case "orca": {
      const parts = [t("host.loginSource.orca")];
      if (login.account !== undefined) {
        parts.push(login.account);
      }
      if (login.expiresAt !== undefined) {
        parts.push(t("host.loginSource.validUntil", { date: formatDate(login.expiresAt) }));
      }
      return parts.join(" · ");
    }
    case "host":
      return t("host.loginSource.host");
    case "none":
      return t("host.loginSource.none");
  }
}

/** Label of the action: «Renew» if a valid hello-orca login already exists, otherwise «Sign in». */
export function loginActionLabel(login: Pick<AgentLoginStatus, "source" | "state">): string {
  return login.source === "orca" && login.state !== "expired" ? t("host.loginAction.renew") : t("host.loginAction.signIn");
}
