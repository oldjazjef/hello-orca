import { z } from "zod";
import { t } from "../i18n/index.js";

export const SERVICE_NAMES = ["server", "postgres", "caddy"] as const;
export type ServiceName = (typeof SERVICE_NAMES)[number];

/** One line of `docker compose ps --format json` (other fields are ignored). */
const PsEntry = z.looseObject({
  Service: z.string(),
  State: z.string(),
  Health: z.string().optional(),
  Status: z.string().optional(),
});

export interface ComposeService {
  service: string;
  state: string;
  /** `healthy`, `unhealthy`, `starting`, or `null` if the service has no healthcheck. */
  health: string | null;
  detail: string;
}

export type ParseResult = { ok: true; services: ComposeService[] } | { ok: false; error: string };

/**
 * Compose v2.21+ prints one JSON object per line, older versions a JSON array. Both are read.
 */
export function parseComposePs(output: string): ParseResult {
  const text = output.trim();
  if (text === "") {
    return { ok: true, services: [] };
  }
  let entries: unknown[];
  try {
    if (text.startsWith("[")) {
      const json: unknown = JSON.parse(text);
      if (!Array.isArray(json)) {
        return { ok: false, error: t("compose.unexpectedOutput") };
      }
      entries = json;
    } else {
      entries = text
        .split(/\r?\n/)
        .filter((line) => line.trim() !== "")
        .map((line): unknown => JSON.parse(line));
    }
  } catch {
    return { ok: false, error: t("compose.invalidJson") };
  }
  const services: ComposeService[] = [];
  for (const entry of entries) {
    const parsed = PsEntry.safeParse(entry);
    if (!parsed.success) {
      return { ok: false, error: t("compose.unexpectedFormat") };
    }
    const health = parsed.data.Health;
    services.push({
      service: parsed.data.Service,
      state: parsed.data.State,
      health: health === undefined || health === "" ? null : health,
      detail: parsed.data.Status ?? "",
    });
  }
  return { ok: true, services };
}

export type Phase = "stopped" | "starting" | "running" | "degraded";

export interface ServiceInfo {
  service: ServiceName;
  /** Raw Compose state (`running`, `exited`, …) or `missing` if the container does not exist. */
  state: string;
  health: string | null;
  ok: boolean;
  detail: string;
}

export interface StackSummary {
  phase: Phase;
  services: ServiceInfo[];
}

const UP_STATES = new Set(["running", "restarting", "created"]);

/** Summarizes the services into one overall state: all three running and (if checked) healthy = `running`. */
export function summarizeStack(services: readonly ComposeService[]): StackSummary {
  const infos: ServiceInfo[] = SERVICE_NAMES.map((name) => {
    const found = services.find((service) => service.service === name);
    if (found === undefined) {
      return { service: name, state: "missing", health: null, ok: false, detail: "" };
    }
    const ok = found.state === "running" && (found.health === null || found.health === "healthy");
    return { service: name, state: found.state, health: found.health, ok, detail: found.detail };
  });
  let phase: Phase;
  if (!infos.some((info) => UP_STATES.has(info.state))) {
    phase = "stopped";
  } else if (infos.every((info) => info.ok)) {
    phase = "running";
  } else if (infos.some((info) => info.health === "unhealthy" || info.state === "exited" || info.state === "dead")) {
    phase = "degraded";
  } else {
    phase = "starting";
  }
  return { phase, services: infos };
}
