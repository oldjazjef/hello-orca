import { z } from "zod";
import {
  ConnectorId,
  ConnectorInfo,
  ConnectorNetworkMode,
  ConnectorSettingValues,
  CONNECTOR_SETTING_VALUE_MAX,
  KNOWLEDGE_SOURCE_NAME_MAX,
  KnowledgeSourceAgentOption,
  KnowledgeSourceCounters,
  KnowledgeSourceHostOption,
  KnowledgeSourceLimits,
  KnowledgeSyncRun,
} from "./knowledge-connector-wire.js";
import { ScheduleTrigger } from "./schedules.js";
import { IsoTimestamp } from "./workspaces.js";

// Knowledge connectors, REST side: the sources of a project (a connector with its settings, host, schedule and cost brake).
// The wire side (manifest, documents, host messages, agent tools, pure helpers) is in `knowledge-connector-wire.ts`; it must not
// import `schedules.ts` (which imports `host.ts`, which imports the wire file).

/** A source of a project: a connector with its settings. Secret values never appear; `secretKeys` names the ones that are set. */
export const ConnectorSource = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  connectorId: ConnectorId,
  connectorName: z.string(),
  name: z.string(),
  /** Non-secret settings. */
  settings: ConnectorSettingValues,
  /** Keys of the secret settings that have a value. */
  secretKeys: z.array(z.string()),
  hostId: z.uuid().nullable(),
  hostName: z.string().nullable(),
  schedule: ScheduleTrigger.nullable(),
  timezone: z.string(),
  nextSyncAt: IsoTimestamp.nullable(),
  enabled: z.boolean(),
  networkMode: ConnectorNetworkMode,
  limits: KnowledgeSourceLimits,
  counters: KnowledgeSourceCounters,
  extractionAgentId: z.uuid().nullable(),
  extractionAgentHandle: z.string().nullable(),
  webhookEnabled: z.boolean(),
  /** Path to call (`/api/knowledge/sources/:id/webhook`); the token is shown once when it is created. */
  webhookPath: z.string(),
  lastSync: KnowledgeSyncRun.nullable(),
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type ConnectorSource = z.infer<typeof ConnectorSource>;


const SourceName = z.string().trim().min(1, { error: "Please enter a name." }).max(KNOWLEDGE_SOURCE_NAME_MAX);
const SecretValues = z.record(z.string().max(40), z.string().max(CONNECTOR_SETTING_VALUE_MAX));

/** Body of `POST …/knowledge/sources`. */
export const CreateKnowledgeSourceRequest = z.object({
  connectorId: ConnectorId,
  name: SourceName,
  settings: ConnectorSettingValues.default({}),
  /** Values of the secret settings; stored encrypted. */
  secrets: SecretValues.default({}),
  /** The host the connector runs on; without it any online host of the project's runners. */
  hostId: z.uuid().nullish(),
  schedule: ScheduleTrigger.nullish(),
  timezone: z.string().max(60).optional(),
  enabled: z.boolean().default(true),
  networkMode: ConnectorNetworkMode.default("allowlist"),
  limits: KnowledgeSourceLimits.partial().default({}),
  extractionAgentId: z.uuid().nullish(),
  webhookEnabled: z.boolean().default(false),
});
export type CreateKnowledgeSourceRequest = z.output<typeof CreateKnowledgeSourceRequest>;
export type CreateKnowledgeSourceRequestInput = z.input<typeof CreateKnowledgeSourceRequest>;

/** Body of `PUT …/knowledge/sources/:id`: only the given fields change; a secret of `null` is deleted, a missing one stays. */
export const UpdateKnowledgeSourceRequest = z
  .object({
    name: SourceName.optional(),
    settings: ConnectorSettingValues.optional(),
    secrets: z.record(z.string().max(40), z.string().max(CONNECTOR_SETTING_VALUE_MAX).nullable()).optional(),
    hostId: z.uuid().nullable().optional(),
    schedule: ScheduleTrigger.nullable().optional(),
    timezone: z.string().max(60).optional(),
    enabled: z.boolean().optional(),
    networkMode: ConnectorNetworkMode.optional(),
    limits: KnowledgeSourceLimits.partial().optional(),
    extractionAgentId: z.uuid().nullable().optional(),
    webhookEnabled: z.boolean().optional(),
  })
  .refine((request) => Object.values(request).some((value) => value !== undefined), { error: "Nothing to change." });
export type UpdateKnowledgeSourceRequest = z.output<typeof UpdateKnowledgeSourceRequest>;

/** Response of create, update (when the webhook was switched on) and token regeneration: `webhookToken` appears only here, once. */
export const KnowledgeSourceSaved = z.object({ source: ConnectorSource, webhookToken: z.string().nullable() });
export type KnowledgeSourceSaved = z.infer<typeof KnowledgeSourceSaved>;

export const KnowledgeSourceListResponse = z.object({
  sources: z.array(ConnectorSource),
  connectors: z.array(ConnectorInfo),
  hosts: z.array(KnowledgeSourceHostOption),
  agents: z.array(KnowledgeSourceAgentOption),
});
export type KnowledgeSourceListResponse = z.infer<typeof KnowledgeSourceListResponse>;

