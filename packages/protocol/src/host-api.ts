import { z } from "zod";
import { HostCapability, HostResources, RunnerState } from "./host.js";
import { AgentLoginStatus } from "./logins.js";
import { IsoTimestamp } from "./workspaces.js";

// REST-Schemas für Hosts und Runner (FR-HOST-01/04/05/06, FR-RUN-01/05). Das Drahtprotokoll steht in `host.ts`.

export const HostStatus = z.enum(["online", "offline", "paused"]);
export type HostStatus = z.infer<typeof HostStatus>;

export const RunnerPolicy = z.enum(["own_only", "approval", "everyone"]);
export type RunnerPolicy = z.infer<typeof RunnerPolicy>;

/** Maximalwert für gleichzeitige Runner pro Host. */
export const MAX_RUNNERS_LIMIT = 32;
export const HOST_NAME_MAX_LENGTH = 100;

export const HostName = z
  .string()
  .trim()
  .min(1, { error: "Bitte einen Namen eingeben." })
  .max(HOST_NAME_MAX_LENGTH, { error: "Höchstens 100 Zeichen erlaubt." });

// ---------------------------------------------------------------- Registrierungs-Token (FR-HOST-01)

/** Antwort von `POST /api/workspaces/:id/hosts/registration-tokens`; der Token steckt nur hier, einmalig. */
export const CreateRegistrationTokenResponse = z.object({
  /** Vollständiger Befehl: `orca-host join <publicUrl>/hosts/join/<token>`. */
  join: z.string(),
  expiresAt: IsoTimestamp,
});
export type CreateRegistrationTokenResponse = z.infer<typeof CreateRegistrationTokenResponse>;

/** Body von `POST /api/hosts/enroll` (öffentlich, die Authentisierung ist der einmalige Token). */
export const EnrollHostRequest = z.object({
  registrationToken: z.string().min(1).max(500),
  name: HostName,
});
export type EnrollHostRequest = z.infer<typeof EnrollHostRequest>;

export const EnrollHostResponse = z.object({
  hostId: z.uuid(),
  /** Langlebiges Host-Token; der Server speichert nur den Hash. */
  hostToken: z.string(),
  workspaceId: z.uuid(),
});
export type EnrollHostResponse = z.infer<typeof EnrollHostResponse>;

// ---------------------------------------------------------------- Hosts

export const Host = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  name: z.string(),
  ownerId: z.uuid(),
  ownerName: z.string(),
  status: HostStatus,
  capabilities: z.array(HostCapability),
  resources: HostResources.nullable(),
  version: z.string().nullable(),
  maxRunners: z.number().int(),
  /** Runner in den Zuständen `starting` und `running`. */
  activeRunners: z.number().int(),
  lastSeenAt: IsoTimestamp.nullable(),
  /** Anmeldestatus der CLIs auf dem Host; `null`, solange der Host keinen gemeldet hat. */
  logins: z.array(AgentLoginStatus).nullable(),
  createdAt: IsoTimestamp,
});
export type Host = z.infer<typeof Host>;

export const HostListResponse = z.object({ hosts: z.array(Host) });
export type HostListResponse = z.infer<typeof HostListResponse>;

/** Body von `PATCH /api/workspaces/:id/hosts/:hostId`; mindestens ein Feld. */
export const UpdateHostRequest = z
  .object({
    paused: z.boolean().optional(),
    maxRunners: z.number().int().min(1).max(MAX_RUNNERS_LIMIT).optional(),
  })
  .refine((value) => value.paused !== undefined || value.maxRunners !== undefined, { error: "Mindestens ein Feld angeben." });
export type UpdateHostRequest = z.infer<typeof UpdateHostRequest>;

// ---------------------------------------------------------------- Runner

export const Runner = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  hostId: z.uuid(),
  hostName: z.string(),
  ownerId: z.uuid(),
  ownerName: z.string(),
  policy: RunnerPolicy,
  state: RunnerState,
  error: z.string().nullable(),
  createdAt: IsoTimestamp,
  stoppedAt: IsoTimestamp.nullable(),
  lastHeartbeatAt: IsoTimestamp.nullable(),
});
export type Runner = z.infer<typeof Runner>;

export const RunnerListResponse = z.object({ runners: z.array(Runner) });
export type RunnerListResponse = z.infer<typeof RunnerListResponse>;

/** Body von `POST /api/workspaces/:id/projects/:projectId/runners`. */
export const StartRunnerRequest = z.object({ hostId: z.uuid() });
export type StartRunnerRequest = z.infer<typeof StartRunnerRequest>;

/** Body von `PATCH .../runners/:runnerId`. */
export const UpdateRunnerRequest = z.object({ policy: RunnerPolicy });
export type UpdateRunnerRequest = z.infer<typeof UpdateRunnerRequest>;
