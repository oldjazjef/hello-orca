import { z } from "zod";
import { ChatMessage } from "./chat.js";
import { Runner } from "./host-api.js";
import { Job } from "./jobs.js";
import { LoginCode } from "./logins.js";

// Realtime: browser WebSocket (`/api/projects/stream`) and internal pub/sub bus (FR-SRV-04b).

/** Path of the browser WebSocket (same origin and port as the API). Authentication via session cookie. */
export const PROJECT_STREAM_PATH = "/api/projects/stream";

/** Maximum number of projects a client may subscribe to in one message. */
export const MAX_SUBSCRIBED_PROJECTS = 50;

// ---------------------------------------------------------------- Browser → Server

export const SubscribeMessage = z.object({ type: z.literal("subscribe"), projectIds: z.array(z.uuid()).min(1).max(MAX_SUBSCRIBED_PROJECTS) });
export type SubscribeMessage = z.infer<typeof SubscribeMessage>;

export const UnsubscribeMessage = z.object({ type: z.literal("unsubscribe"), projectIds: z.array(z.uuid()).min(1).max(MAX_SUBSCRIBED_PROJECTS) });
export type UnsubscribeMessage = z.infer<typeof UnsubscribeMessage>;

export const ProjectClientMessage = z.discriminatedUnion("type", [SubscribeMessage, UnsubscribeMessage]);
export type ProjectClientMessage = z.infer<typeof ProjectClientMessage>;

// ---------------------------------------------------------------- Server → Browser

export const MessageCreatedEvent = z.object({ type: z.literal("messageCreated"), projectId: z.uuid(), message: ChatMessage });
export type MessageCreatedEvent = z.infer<typeof MessageCreatedEvent>;

/** An existing message has changed, e.g. an agent's question was answered. */
export const MessageUpdatedEvent = z.object({ type: z.literal("messageUpdated"), projectId: z.uuid(), message: ChatMessage });
export type MessageUpdatedEvent = z.infer<typeof MessageUpdatedEvent>;

export const JobUpdatedEvent = z.object({ type: z.literal("jobUpdated"), projectId: z.uuid(), job: Job });
export type JobUpdatedEvent = z.infer<typeof JobUpdatedEvent>;

export const RunnerUpdatedEvent = z.object({ type: z.literal("runnerUpdated"), projectId: z.uuid(), runner: Runner });
export type RunnerUpdatedEvent = z.infer<typeof RunnerUpdatedEvent>;

/** New output of a job (FR-JOB-06). IDs only: the browser fetches the blocks from its last `seq` onward. */
export const JobOutputEvent = z.object({ type: z.literal("jobOutput"), projectId: z.uuid(), jobId: z.uuid(), seq: z.number().int().min(1) });
export type JobOutputEvent = z.infer<typeof JobOutputEvent>;

/** A board of the project has changed. Only the version: the browser fetches the changes from its version onward. */
export const BoardChangedEvent = z.object({ type: z.literal("boardChanged"), projectId: z.uuid(), boardId: z.uuid(), version: z.number().int().min(1) });
export type BoardChangedEvent = z.infer<typeof BoardChangedEvent>;

/** The project's list of boards changed (new, renamed, deleted). The browser reloads the list. */
export const BoardsChangedEvent = z.object({ type: z.literal("boardsChanged"), projectId: z.uuid() });
export type BoardsChangedEvent = z.infer<typeof BoardsChangedEvent>;

/** The project's separate chats changed (new, renamed, archived, new message). The browser reloads the list. */
export const ChatsChangedEvent = z.object({ type: z.literal("chatsChanged"), projectId: z.uuid() });
export type ChatsChangedEvent = z.infer<typeof ChatsChangedEvent>;

/** The project's schedules changed (new, changed, deleted, started). The browser reloads them. */
export const SchedulesChangedEvent = z.object({ type: z.literal("schedulesChanged"), projectId: z.uuid() });
export type SchedulesChangedEvent = z.infer<typeof SchedulesChangedEvent>;

/** The project's knowledge changed (entries, review state, settings). The browser reloads the open knowledge views. */
export const KnowledgeChangedEvent = z.object({ type: z.literal("knowledgeChanged"), projectId: z.uuid() });
export type KnowledgeChangedEvent = z.infer<typeof KnowledgeChangedEvent>;

/** A knowledge source (connector) or one of its sync runs changed: status, counters, documents. The browser reloads the source list. */
export const KnowledgeSourcesChangedEvent = z.object({ type: z.literal("knowledgeSourcesChanged"), projectId: z.uuid(), sourceId: z.uuid().nullable() });
export type KnowledgeSourcesChangedEvent = z.infer<typeof KnowledgeSourcesChangedEvent>;

/** The project was deleted. Open views leave it; no further events arrive. */
export const ProjectDeletedEvent = z.object({ type: z.literal("projectDeleted"), projectId: z.uuid() });
export type ProjectDeletedEvent = z.infer<typeof ProjectDeletedEvent>;

/** Events of a project that the server sends to subscribed browsers. */
export const ProjectEvent = z.discriminatedUnion("type", [MessageCreatedEvent, MessageUpdatedEvent, JobUpdatedEvent, RunnerUpdatedEvent, JobOutputEvent, BoardChangedEvent, BoardsChangedEvent, ChatsChangedEvent, SchedulesChangedEvent, KnowledgeChangedEvent, KnowledgeSourcesChangedEvent, ProjectDeletedEvent]);
export type ProjectEvent = z.infer<typeof ProjectEvent>;

export const SubscribedMessage = z.object({ type: z.literal("subscribed"), projectIds: z.array(z.uuid()) });
export type SubscribedMessage = z.infer<typeof SubscribedMessage>;

export const StreamErrorCode = z.enum(["forbidden", "invalid_message"]);
export type StreamErrorCode = z.infer<typeof StreamErrorCode>;

/** Error for a client message (e.g. subscribing to a project the user is not a member of); the connection stays open. */
export const StreamErrorMessage = z.object({
  type: z.literal("error"),
  code: StreamErrorCode,
  message: z.string(),
  projectIds: z.array(z.uuid()).optional(),
});
export type StreamErrorMessage = z.infer<typeof StreamErrorMessage>;

export const ProjectServerMessage = z.discriminatedUnion("type", [
  MessageCreatedEvent,
  MessageUpdatedEvent,
  JobUpdatedEvent,
  RunnerUpdatedEvent,
  JobOutputEvent,
  BoardChangedEvent,
  BoardsChangedEvent,
  ChatsChangedEvent,
  SchedulesChangedEvent,
  KnowledgeChangedEvent,
  KnowledgeSourcesChangedEvent,
  ProjectDeletedEvent,
  SubscribedMessage,
  StreamErrorMessage,
]);
export type ProjectServerMessage = z.infer<typeof ProjectServerMessage>;

// ---------------------------------------------------------------- Internal pub/sub

/** Name of the PostgreSQL channel for `LISTEN`/`NOTIFY`. */
export const PUBSUB_CHANNEL = "orca_events";

/** Upper limit for the payload of a notification; PostgreSQL allows at most 8000 bytes. */
export const PUBSUB_MAX_PAYLOAD_BYTES = 7500;

/**
 * Events between server replicas. They contain only IDs; the recipients load the data from the database
 * (FR-SRV-04b) so that the payload stays small.
 */
export const PubSubEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("messageCreated"), projectId: z.uuid(), messageId: z.uuid() }),
  z.object({ type: z.literal("messageUpdated"), projectId: z.uuid(), messageId: z.uuid() }),
  z.object({ type: z.literal("jobUpdated"), projectId: z.uuid(), jobId: z.uuid() }),
  z.object({ type: z.literal("runnerUpdated"), projectId: z.uuid(), runnerId: z.uuid() }),
  z.object({ type: z.literal("jobOutput"), projectId: z.uuid(), jobId: z.uuid(), seq: z.number().int().min(1) }),
  z.object({ type: z.literal("boardChanged"), projectId: z.uuid(), boardId: z.uuid(), version: z.number().int().min(1) }),
  z.object({ type: z.literal("boardsChanged"), projectId: z.uuid() }),
  z.object({ type: z.literal("chatsChanged"), projectId: z.uuid() }),
  z.object({ type: z.literal("schedulesChanged"), projectId: z.uuid() }),
  z.object({ type: z.literal("knowledgeChanged"), projectId: z.uuid() }),
  z.object({ type: z.literal("knowledgeSourcesChanged"), projectId: z.uuid(), sourceId: z.uuid().nullable() }),
  /** The project is deleted; the data no longer exists, so the event carries only the ID. */
  z.object({ type: z.literal("projectDeleted"), projectId: z.uuid() }),
  /** To the replica holding the host's socket: send `assignJob` for the job. */
  z.object({ type: z.literal("hostAssignJob"), hostId: z.uuid(), jobId: z.uuid() }),
  /** To the replica holding the host's socket: send `cancelJob` for the job. */
  z.object({ type: z.literal("hostCancelJob"), hostId: z.uuid(), jobId: z.uuid() }),
  /** To the replica holding the host's socket: send `mergeChangeSet` for the change set (FR-MERGE-03). */
  z.object({ type: z.literal("hostMergeChangeSet"), hostId: z.uuid(), jobId: z.uuid(), changeSetId: z.uuid() }),
  /** To the replica holding the host's socket: send `refreshChangeSet` for the change set (FR-CHAT-06). */
  z.object({ type: z.literal("hostRefreshChangeSet"), hostId: z.uuid(), jobId: z.uuid(), changeSetId: z.uuid() }),
  /** To the replica holding the host's socket: send `runConnector` for the sync run (knowledge connectors). */
  z.object({ type: z.literal("hostRunConnector"), hostId: z.uuid(), runId: z.uuid() }),
  /** To the replica holding the host's socket: send `cancelConnectorRun`. */
  z.object({ type: z.literal("hostCancelConnectorRun"), hostId: z.uuid(), runId: z.uuid() }),
  /** To the replica holding the host's socket: send `stopRunner` (e.g. when deleting the project, the row is already gone then). */
  z.object({ type: z.literal("hostStopRunner"), hostId: z.uuid(), runnerId: z.uuid() }),
  /** To the replica holding the host's socket: send `runnerLimits` with the project's current limits ("Sandbox" plugin). */
  z.object({ type: z.literal("hostRunnerLimits"), hostId: z.uuid(), runnerId: z.uuid(), projectId: z.uuid() }),
  /** To the replica holding the host's socket: send the stored `agentResponse` for this request. */
  z.object({ type: z.literal("hostAgentResponse"), hostId: z.uuid(), jobId: z.uuid(), requestId: z.uuid() }),
  /** To the replica holding the host's socket: send `startLogin` (the provider is in the flow in the database). */
  z.object({ type: z.literal("hostStartLogin"), hostId: z.uuid(), flowId: z.uuid() }),
  /**
   * To the replica holding the host's socket: pass on the confirmation code. The code only travels through this
   * ephemeral NOTIFY (and only if another replica holds the socket), never into a table.
   */
  z.object({ type: z.literal("hostLoginCode"), hostId: z.uuid(), flowId: z.uuid(), code: LoginCode }),
  z.object({ type: z.literal("hostCancelLogin"), hostId: z.uuid(), flowId: z.uuid() }),
  z.object({ type: z.literal("hostRecheckLogins"), hostId: z.uuid() }),
  /** To the replica holding the host's socket: close the connection (host revoked or owner removed from the workspace). */
  z.object({ type: z.literal("hostDisconnect"), hostId: z.uuid() }),
  /** To all replicas: the session has ended (sign-out); browser streams of this session are closed. */
  z.object({ type: z.literal("sessionRevoked"), sessionId: z.string().min(1).max(128) }),
  /** To all replicas: all of the user's sessions (except `exceptSessionId`) have ended; their browser streams are closed. */
  z.object({ type: z.literal("userSessionsRevoked"), userId: z.uuid(), exceptSessionId: z.string().min(1).max(128).optional() }),
  /** To all replicas: the user is no longer a member of the workspace; their subscriptions to its projects end. */
  z.object({ type: z.literal("workspaceMemberRemoved"), workspaceId: z.uuid(), userId: z.uuid() }),
]);
export type PubSubEvent = z.infer<typeof PubSubEvent>;
