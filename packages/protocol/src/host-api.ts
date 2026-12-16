import { z } from "zod";
import { HostCapability, HostResources, RunnerState } from "./host.js";
import { AgentLoginStatus } from "./logins.js";
import { IsoTimestamp } from "./workspaces.js";

// REST schemas for hosts and runners (FR-HOST-01/04/05/06, FR-RUN-01/05). The wire protocol is in `host.ts`.

export const HostStatus = z.enum(["online", "offline", "paused"]);
export type HostStatus = z.infer<typeof HostStatus>;

export const RunnerPolicy = z.enum(["own_only", "approval", "everyone"]);
export type RunnerPolicy = z.infer<typeof RunnerPolicy>;

/** Maximum value for concurrent runners per host. */
export const MAX_RUNNERS_LIMIT = 32;
export const HOST_NAME_MAX_LENGTH = 100;

export const HostName = z
  .string()
  .trim()
  .min(1, { error: "Please enter a name." })
  .max(HOST_NAME_MAX_LENGTH, { error: "At most 100 characters allowed." });

// ---------------------------------------------------------------- Registrierungs-Token (FR-HOST-01)

/** One-command host setup per shell: pulls the published images, joins and starts the daemon (docker/orca-host.*). */
export const HostSetupCommands = z.object({
  /** Windows PowerShell. */
  windows: z.string(),
  /** Linux and macOS (bash). */
  unix: z.string(),
});
export type HostSetupCommands = z.infer<typeof HostSetupCommands>;

/** Response of `POST /api/workspaces/:id/hosts/registration-tokens`; the token appears only here, once. */
export const CreateRegistrationTokenResponse = z.object({
  /** Full command: `orca-host join <publicUrl>/hosts/join/<token>`. */
  join: z.string(),
  /** The same link as one command that installs and starts orca-host in a container. */
  setup: HostSetupCommands,
  expiresAt: IsoTimestamp,
});
export type CreateRegistrationTokenResponse = z.infer<typeof CreateRegistrationTokenResponse>;

/** Body of `POST /api/hosts/enroll` (public, authentication is the one-time token). */
export const EnrollHostRequest = z.object({
  registrationToken: z.string().min(1).max(500),
  name: HostName,
});
export type EnrollHostRequest = z.infer<typeof EnrollHostRequest>;

export const EnrollHostResponse = z.object({
  hostId: z.uuid(),
  /** Long-lived host token; the server stores only the hash. */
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
  /** Runners in the states `starting` and `running`. */
  activeRunners: z.number().int(),
  lastSeenAt: IsoTimestamp.nullable(),
  /** Sign-in status of the CLIs on the host; `null` as long as the host has not reported one. */
  logins: z.array(AgentLoginStatus).nullable(),
  createdAt: IsoTimestamp,
});
export type Host = z.infer<typeof Host>;

export const HostListResponse = z.object({ hosts: z.array(Host) });
export type HostListResponse = z.infer<typeof HostListResponse>;

/** Body of `PATCH /api/workspaces/:id/hosts/:hostId`; at least one field. */
export const UpdateHostRequest = z
  .object({
    paused: z.boolean().optional(),
    maxRunners: z.number().int().min(1).max(MAX_RUNNERS_LIMIT).optional(),
  })
  .refine((value) => value.paused !== undefined || value.maxRunners !== undefined, { error: "Specify at least one field." });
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

/** Body of `POST /api/workspaces/:id/projects/:projectId/runners`. */
export const StartRunnerRequest = z.object({ hostId: z.uuid() });
export type StartRunnerRequest = z.infer<typeof StartRunnerRequest>;

/** Body of `PATCH .../runners/:runnerId`. */
export const UpdateRunnerRequest = z.object({ policy: RunnerPolicy });
export type UpdateRunnerRequest = z.infer<typeof UpdateRunnerRequest>;

// ---------------------------------------------------------------- One-command host setup

/** Repository the setup scripts and images are published from. */
export const HOST_SETUP_REPOSITORY = "oldjazjef/hello-orca";

const RELEASE_VERSION = /^\d+\.\d+\.\d+$/;

function quotePowerShell(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function quoteBash(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * Builds the one-command setup for a join link. A release version (1.2.3) pins the script (tag v1.2.3) and the images
 * (ghcr.io/oldjazjef/orca-{host,runner}:1.2.3) to the server's version, so host and server speak the same protocol;
 * any other version (e.g. "dev") uses the script from main and the images tagged latest.
 */
export function hostSetupCommands(joinUrl: string, serverVersion: string): HostSetupCommands {
  const release = RELEASE_VERSION.test(serverVersion);
  const ref = release ? `v${serverVersion}` : "main";
  const version = release ? serverVersion : "latest";
  const base = `https://raw.githubusercontent.com/${HOST_SETUP_REPOSITORY}/${ref}/docker`;
  return {
    windows: `& ([scriptblock]::Create((irm ${base}/orca-host.ps1))) setup ${quotePowerShell(joinUrl)} -Version ${version}`,
    unix: `curl -fsSL ${base}/orca-host.sh | bash -s -- setup ${quoteBash(joinUrl)} --version ${version}`,
  };
}
