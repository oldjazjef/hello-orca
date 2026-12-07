import { z } from "zod";

export const SERVICE_NAMES = ["server", "postgres", "caddy"] as const;
export type ServiceName = (typeof SERVICE_NAMES)[number];

/** Eine Zeile von `docker compose ps --format json` (weitere Felder werden ignoriert). */
const PsEntry = z.looseObject({
  Service: z.string(),
  State: z.string(),
  Health: z.string().optional(),
  Status: z.string().optional(),
});

export interface ComposeService {
  service: string;
  state: string;
  /** `healthy`, `unhealthy`, `starting` oder `null`, wenn der Dienst keinen Healthcheck hat. */
  health: string | null;
  detail: string;
}

export type ParseResult = { ok: true; services: ComposeService[] } | { ok: false; error: string };

/**
 * Compose v2.21+ gibt ein JSON-Objekt pro Zeile aus, ältere Versionen ein JSON-Array. Beides wird gelesen.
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
        return { ok: false, error: "Unerwartete Ausgabe von «docker compose ps»." };
      }
      entries = json;
    } else {
      entries = text
        .split(/\r?\n/)
        .filter((line) => line.trim() !== "")
        .map((line): unknown => JSON.parse(line));
    }
  } catch {
    return { ok: false, error: "Die Ausgabe von «docker compose ps» ist kein gültiges JSON." };
  }
  const services: ComposeService[] = [];
  for (const entry of entries) {
    const parsed = PsEntry.safeParse(entry);
    if (!parsed.success) {
      return { ok: false, error: "Unerwartetes Format in der Ausgabe von «docker compose ps»." };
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
  /** Rohzustand von Compose (`running`, `exited`, …) oder `fehlt`, wenn der Container nicht existiert. */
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

/** Fasst die Dienste zu einem Gesamtzustand zusammen: alle drei laufen und sind (falls geprüft) gesund = `running`. */
export function summarizeStack(services: readonly ComposeService[]): StackSummary {
  const infos: ServiceInfo[] = SERVICE_NAMES.map((name) => {
    const found = services.find((service) => service.service === name);
    if (found === undefined) {
      return { service: name, state: "fehlt", health: null, ok: false, detail: "" };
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
