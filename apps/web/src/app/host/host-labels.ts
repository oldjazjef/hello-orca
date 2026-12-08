import type { AgentLoginStatus, Host, HostStatus, LoginState, Runner, RunnerPolicy, RunnerState } from "@orca/protocol";

export const POLICY_LABELS: Record<RunnerPolicy, string> = {
  own_only: "nur eigene Jobs",
  approval: "mit Freigabe",
  everyone: "alle im Projekt",
};

export const ALL_POLICIES: readonly RunnerPolicy[] = ["own_only", "approval", "everyone"];

export const RUNNER_STATE_LABELS: Record<RunnerState, string> = {
  starting: "startet",
  running: "läuft",
  stopped: "gestoppt",
  failed: "fehlgeschlagen",
};

const STATUS_LABELS: Record<HostStatus, string> = { online: "online", offline: "offline", paused: "pausiert" };

/** Statusanzeige (FR-HOST-04): online, offline, pausiert oder ausgelastet (alle Runner-Plätze belegt). */
export function hostStatusLabel(host: Pick<Host, "status" | "activeRunners" | "maxRunners">): string {
  if (host.status === "online" && host.activeRunners >= host.maxRunners) {
    return "ausgelastet";
  }
  return STATUS_LABELS[host.status];
}

/** Hosts, auf denen der Benutzer jetzt einen Runner hochfahren kann: eigene, online, mit freiem Platz. */
export function startableHosts(hosts: readonly Host[], userId: string | undefined): Host[] {
  return hosts.filter((host) => host.ownerId === userId && host.status === "online" && host.activeRunners < host.maxRunners);
}

export function isActiveRunner(runner: Pick<Runner, "state">): boolean {
  return runner.state === "starting" || runner.state === "running";
}

export function capabilityText(host: Pick<Host, "capabilities">): string {
  return host.capabilities.length === 0
    ? "–"
    : host.capabilities.map((capability) => (capability.version === undefined ? capability.name : `${capability.name} ${capability.version}`)).join(", ");
}

/** Anzeige des Anmeldestatus einer CLI auf einem Host. */
export const LOGIN_STATE_LABELS: Record<LoginState, string> = {
  ok: "Angemeldet",
  expiring: "Läuft bald ab",
  expired: "Abgelaufen",
  missing: "Nicht angemeldet",
};

export const LOGIN_STATE_VARIANTS: Record<LoginState, "success" | "warning" | "danger" | "neutral"> = {
  ok: "success",
  expiring: "warning",
  expired: "danger",
  missing: "neutral",
};

/** Woher der Runner den Login nimmt, in Worten. */
export function loginSourceText(login: Pick<AgentLoginStatus, "source" | "account" | "expiresAt">): string {
  switch (login.source) {
    case "orca": {
      const parts = ["In hello-orca angemeldet"];
      if (login.account !== undefined) {
        parts.push(login.account);
      }
      if (login.expiresAt !== undefined) {
        parts.push(`gültig bis ${new Date(login.expiresAt).toLocaleDateString("de-CH")}`);
      }
      return parts.join(" · ");
    }
    case "host":
      return "Login der CLI auf dem Rechner, vor jedem Job frisch übernommen";
    case "none":
      return "Kein Login gefunden";
  }
}

/** Beschriftung der Aktion: «Erneuern», wenn schon ein gültiger hello-orca-Login besteht, sonst «Anmelden». */
export function loginActionLabel(login: Pick<AgentLoginStatus, "source" | "state">): string {
  return login.source === "orca" && login.state !== "expired" ? "Erneuern" : "Anmelden";
}
