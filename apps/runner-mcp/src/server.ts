import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type AgentOutcome, type AgentToolResult, AskHumanInput, type ChatMessage, PostMessageInput, ReadMessagesInput } from "@orca/protocol";
import type { AgentCaller } from "./socket-client.js";

/** Name des Servers, wie Claude ihn in `mcp__<name>__<tool>` sieht (siehe `ORCA_MCP_SERVER` im Host). */
export const RUNNER_MCP_NAME = "orca";
export const RUNNER_MCP_VERSION = "0.1.0";

/**
 * Der MCP-Server des Runners (FR-MCP-01): stellt Claude die Orca-Werkzeuge bereit. Er hält keine Zugangsdaten und keinen
 * Zustand; jeder Aufruf wird über `caller` an den Host weitergereicht. Die Eingabeschemas sind dieselben Zod-Schemas wie im
 * Protokoll, damit Host, Server und dieser MCP-Server dieselbe Form haben.
 */
export function createRunnerMcpServer(caller: AgentCaller): McpServer {
  const server = new McpServer({ name: RUNNER_MCP_NAME, version: RUNNER_MCP_VERSION });

  server.registerTool(
    "post_message",
    {
      title: "Nachricht schreiben",
      description: "Schreibt eine Nachricht in den Thread dieses Auftrags im Orca-Chat. Für Zwischenstände und Ergebnisse, die Menschen sehen sollen.",
      inputSchema: PostMessageInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "post_message", input })),
  );

  server.registerTool(
    "ask_human",
    {
      title: "Menschen fragen",
      description:
        "Stellt dem Projekt eine Frage in den Thread dieses Auftrags und wartet, bis ein Mensch im Thread antwortet. Die Antwort kommt als Ergebnis dieses Werkzeugs zurück. Nur nutzen, wenn du ohne Antwort nicht weiterarbeiten kannst.",
      inputSchema: AskHumanInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "ask_human", input })),
  );

  server.registerTool(
    "read_messages",
    {
      title: "Chatverlauf lesen",
      description:
        "Liest Nachrichten des Projekts: scope \"thread\" den Thread dieses Auftrags, scope \"main\" den Hauptkanal. Mit mentionsMe nur Nachrichten, die dich erwähnen. Mit before weitere, ältere Seiten. Nur bei Bedarf nutzen.",
      inputSchema: ReadMessagesInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "read_messages", input })),
  );

  return server;
}

/** Übersetzt ein Ergebnis des Hosts in eine Antwort des Werkzeugs; Fehler kommen als `isError` mit der deutschen Meldung. */
export function toToolResult(outcome: AgentOutcome): CallToolResult {
  if (!outcome.ok) {
    return { isError: true, content: [{ type: "text", text: outcome.error }] };
  }
  return { content: [{ type: "text", text: describeResult(outcome.result) }] };
}

/** Lesbarer Text zum Ergebnis eines Werkzeugs; `read_messages` liefert JSON, damit Claude die Felder genau sieht. */
export function describeResult(result: AgentToolResult): string {
  switch (result.tool) {
    case "post_message":
      return `Nachricht gespeichert (ID ${result.messageId}).`;
    case "ask_human":
      return `Antwort von ${result.author ?? "einem Menschen"}:\n${result.answer}`;
    case "read_messages":
      return JSON.stringify({ messages: result.messages.map(compactMessage), nextCursor: result.nextCursor }, null, 2);
  }
}

/** Die Felder einer Nachricht, die Claude braucht; ohne Verweise auf interne Strukturen. */
function compactMessage(message: ChatMessage): Record<string, unknown> {
  return {
    id: message.id,
    kind: message.kind,
    author: message.authorName,
    createdAt: message.createdAt,
    threadId: message.threadId,
    body: message.body,
    ...(message.question === null ? {} : { question: message.question.status }),
  };
}
