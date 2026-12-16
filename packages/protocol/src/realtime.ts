import { z } from "zod";
import { ChatMessage } from "./chat.js";
import { Runner } from "./host-api.js";
import { Job } from "./jobs.js";
import { LoginCode } from "./logins.js";

// Echtzeit: Browser-WebSocket (`/api/projects/stream`) und interner Pub/Sub-Bus (FR-SRV-04b).

/** Pfad des Browser-WebSockets (derselbe Origin und Port wie die API). Authentifizierung per Session-Cookie. */
export const PROJECT_STREAM_PATH = "/api/projects/stream";

/** Höchstzahl Projekte, die ein Client in einer Nachricht abonnieren darf. */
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

/** Eine bestehende Nachricht hat sich geändert, z. B. eine Frage eines Agents wurde beantwortet. */
export const MessageUpdatedEvent = z.object({ type: z.literal("messageUpdated"), projectId: z.uuid(), message: ChatMessage });
export type MessageUpdatedEvent = z.infer<typeof MessageUpdatedEvent>;

export const JobUpdatedEvent = z.object({ type: z.literal("jobUpdated"), projectId: z.uuid(), job: Job });
export type JobUpdatedEvent = z.infer<typeof JobUpdatedEvent>;

export const RunnerUpdatedEvent = z.object({ type: z.literal("runnerUpdated"), projectId: z.uuid(), runner: Runner });
export type RunnerUpdatedEvent = z.infer<typeof RunnerUpdatedEvent>;

/** Neue Ausgabe eines Jobs (FR-JOB-06). Nur IDs: der Browser lädt die Blöcke ab seinem letzten `seq` nach. */
export const JobOutputEvent = z.object({ type: z.literal("jobOutput"), projectId: z.uuid(), jobId: z.uuid(), seq: z.number().int().min(1) });
export type JobOutputEvent = z.infer<typeof JobOutputEvent>;

/** Das Board des Projekts hat sich geändert. Nur die Version: der Browser lädt die Änderungen ab seiner Version nach. */
export const BoardChangedEvent = z.object({ type: z.literal("boardChanged"), projectId: z.uuid(), version: z.number().int().min(1) });
export type BoardChangedEvent = z.infer<typeof BoardChangedEvent>;

/** Die eigenen Chats des Projekts haben sich geändert (neu, umbenannt, archiviert, neue Nachricht). Der Browser lädt die Liste neu. */
export const ChatsChangedEvent = z.object({ type: z.literal("chatsChanged"), projectId: z.uuid() });
export type ChatsChangedEvent = z.infer<typeof ChatsChangedEvent>;

/** Das Projekt wurde gelöscht. Offene Ansichten verlassen es; weitere Ereignisse kommen nicht mehr. */
export const ProjectDeletedEvent = z.object({ type: z.literal("projectDeleted"), projectId: z.uuid() });
export type ProjectDeletedEvent = z.infer<typeof ProjectDeletedEvent>;

/** Ereignisse eines Projekts, die der Server an abonnierte Browser sendet. */
export const ProjectEvent = z.discriminatedUnion("type", [MessageCreatedEvent, MessageUpdatedEvent, JobUpdatedEvent, RunnerUpdatedEvent, JobOutputEvent, BoardChangedEvent, ChatsChangedEvent, ProjectDeletedEvent]);
export type ProjectEvent = z.infer<typeof ProjectEvent>;

export const SubscribedMessage = z.object({ type: z.literal("subscribed"), projectIds: z.array(z.uuid()) });
export type SubscribedMessage = z.infer<typeof SubscribedMessage>;

export const StreamErrorCode = z.enum(["forbidden", "invalid_message"]);
export type StreamErrorCode = z.infer<typeof StreamErrorCode>;

/** Fehler zu einer Client-Nachricht (z. B. Abo eines Projekts, in dem der Benutzer kein Mitglied ist); die Verbindung bleibt offen. */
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
  ChatsChangedEvent,
  ProjectDeletedEvent,
  SubscribedMessage,
  StreamErrorMessage,
]);
export type ProjectServerMessage = z.infer<typeof ProjectServerMessage>;

// ---------------------------------------------------------------- Interner Pub/Sub

/** Name des PostgreSQL-Kanals für `LISTEN`/`NOTIFY`. */
export const PUBSUB_CHANNEL = "orca_events";

/** Obergrenze für die Nutzlast einer Benachrichtigung; PostgreSQL erlaubt höchstens 8000 Bytes. */
export const PUBSUB_MAX_PAYLOAD_BYTES = 7500;

/**
 * Ereignisse zwischen Server-Replikas. Sie enthalten nur IDs; die Empfänger laden die Daten aus der Datenbank
 * (FR-SRV-04b), damit die Nutzlast klein bleibt.
 */
export const PubSubEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("messageCreated"), projectId: z.uuid(), messageId: z.uuid() }),
  z.object({ type: z.literal("messageUpdated"), projectId: z.uuid(), messageId: z.uuid() }),
  z.object({ type: z.literal("jobUpdated"), projectId: z.uuid(), jobId: z.uuid() }),
  z.object({ type: z.literal("runnerUpdated"), projectId: z.uuid(), runnerId: z.uuid() }),
  z.object({ type: z.literal("jobOutput"), projectId: z.uuid(), jobId: z.uuid(), seq: z.number().int().min(1) }),
  z.object({ type: z.literal("boardChanged"), projectId: z.uuid(), version: z.number().int().min(1) }),
  z.object({ type: z.literal("chatsChanged"), projectId: z.uuid() }),
  /** Das Projekt ist gelöscht; die Daten gibt es nicht mehr, darum trägt das Ereignis nur die ID. */
  z.object({ type: z.literal("projectDeleted"), projectId: z.uuid() }),
  /** An die Replika, die den Socket des Hosts hält: `assignJob` für den Job senden. */
  z.object({ type: z.literal("hostAssignJob"), hostId: z.uuid(), jobId: z.uuid() }),
  /** An die Replika, die den Socket des Hosts hält: `cancelJob` für den Job senden. */
  z.object({ type: z.literal("hostCancelJob"), hostId: z.uuid(), jobId: z.uuid() }),
  /** An die Replika, die den Socket des Hosts hält: `mergeChangeSet` für das Change Set senden (FR-MERGE-03). */
  z.object({ type: z.literal("hostMergeChangeSet"), hostId: z.uuid(), jobId: z.uuid(), changeSetId: z.uuid() }),
  /** An die Replika, die den Socket des Hosts hält: `refreshChangeSet` für das Change Set senden (FR-CHAT-06). */
  z.object({ type: z.literal("hostRefreshChangeSet"), hostId: z.uuid(), jobId: z.uuid(), changeSetId: z.uuid() }),
  /** An die Replika, die den Socket des Hosts hält: `stopRunner` senden (z. B. beim Löschen des Projekts, die Zeile ist dann schon weg). */
  z.object({ type: z.literal("hostStopRunner"), hostId: z.uuid(), runnerId: z.uuid() }),
  /** An die Replika, die den Socket des Hosts hält: `runnerLimits` mit den aktuellen Grenzen des Projekts senden (Plugin «Sandbox»). */
  z.object({ type: z.literal("hostRunnerLimits"), hostId: z.uuid(), runnerId: z.uuid(), projectId: z.uuid() }),
  /** An die Replika, die den Socket des Hosts hält: das gespeicherte `agentResponse` zu dieser Anfrage senden. */
  z.object({ type: z.literal("hostAgentResponse"), hostId: z.uuid(), jobId: z.uuid(), requestId: z.uuid() }),
  /** An die Replika, die den Socket des Hosts hält: `startLogin` senden (Anbieter steht im Ablauf in der Datenbank). */
  z.object({ type: z.literal("hostStartLogin"), hostId: z.uuid(), flowId: z.uuid() }),
  /**
   * An die Replika, die den Socket des Hosts hält: den Bestätigungscode weiterreichen. Der Code geht nur durch dieses
   * flüchtige NOTIFY (und nur, wenn eine andere Replika den Socket hält), nie in eine Tabelle.
   */
  z.object({ type: z.literal("hostLoginCode"), hostId: z.uuid(), flowId: z.uuid(), code: LoginCode }),
  z.object({ type: z.literal("hostCancelLogin"), hostId: z.uuid(), flowId: z.uuid() }),
  z.object({ type: z.literal("hostRecheckLogins"), hostId: z.uuid() }),
  /** An die Replika, die den Socket des Hosts hält: die Verbindung trennen (Host widerrufen oder Besitzer aus dem Workspace entfernt). */
  z.object({ type: z.literal("hostDisconnect"), hostId: z.uuid() }),
  /** An alle Replikas: die Session ist beendet (Abmeldung); Browser-Streams dieser Session werden geschlossen. */
  z.object({ type: z.literal("sessionRevoked"), sessionId: z.string().min(1).max(128) }),
  /** An alle Replikas: alle Sessions des Benutzers (ausser `exceptSessionId`) sind beendet; deren Browser-Streams werden geschlossen. */
  z.object({ type: z.literal("userSessionsRevoked"), userId: z.uuid(), exceptSessionId: z.string().min(1).max(128).optional() }),
  /** An alle Replikas: der Benutzer ist nicht mehr Mitglied des Workspace; seine Abos auf dessen Projekte enden. */
  z.object({ type: z.literal("workspaceMemberRemoved"), workspaceId: z.uuid(), userId: z.uuid() }),
]);
export type PubSubEvent = z.infer<typeof PubSubEvent>;
