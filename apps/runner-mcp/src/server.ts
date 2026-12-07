import { readFile, stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  type AgentOutcome,
  type AgentToolResult,
  AskHumanInput,
  type ChatMessage,
  detectImageType,
  IMAGE_MAX_BYTES,
  PostImageToolInput,
  PostMessageInput,
  ProposePlanInput,
  ReadMessagesInput,
  RequestJobInput,
} from "@orca/protocol";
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
    "post_image",
    {
      title: "Bild zeigen",
      description:
        "Zeigt ein Bild (PNG, JPEG, GIF, WebP, höchstens 4 MB) mit optionaler Bildunterschrift im Thread dieses Auftrags, z. B. einen Screenshot. path ist absolut oder relativ zum Arbeitsverzeichnis.",
      inputSchema: PostImageToolInput.shape,
    },
    async (input) => toToolResult(await postImage(caller, input)),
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

  server.registerTool(
    "request_job",
    {
      title: "Auftrag an ein Team",
      description:
        "Beauftragt ein anderes Team oder einen anderen Agent des Projekts (target: Handle ohne @). Der Auftrag läuft als eigener Job und gehört dem Menschen, der den aktuellen Auftrag ausgelöst hat. Mit dependsOnCurrent startet er erst, wenn dein Auftrag erfolgreich war. Höchstens 10 Aufträge je Job, höchstens 3 Stufen.",
      inputSchema: RequestJobInput.shape,
    },
    async (input) => {
      const parsed = RequestJobInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "request_job", input: parsed.data }));
    },
  );

  server.registerTool(
    "propose_plan",
    {
      title: "Plan vorschlagen",
      description:
        "Nur für den Koordinator: schlägt dem Projekt einen Plan vor. tasks sind 1 bis 20 Teilaufgaben mit eindeutigem key, target (Handle eines Teams oder Agents), instruction, optional repositories und dependsOn (Schlüssel der Vorgänger, ohne Zyklen). Der Plan wird im Chat gezeigt und nach der Freigabe durch einen Menschen ausgeführt.",
      inputSchema: ProposePlanInput.shape,
    },
    async (input) => {
      const parsed = ProposePlanInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "propose_plan", input: parsed.data }));
    },
  );

  return server;
}

/** Liest die Bilddatei, prüft Grösse und Typ (an den Magic Bytes) und schickt sie als Base64 an den Host. */
async function postImage(caller: AgentCaller, input: PostImageToolInput): Promise<AgentOutcome> {
  const path = resolve(input.path);
  try {
    const info = await stat(path);
    if (!info.isFile()) {
      return { ok: false, error: `«${input.path}» ist keine Datei.` };
    }
    const tooLarge = imageSizeError(info.size);
    if (tooLarge !== undefined) {
      return { ok: false, error: tooLarge };
    }
    const bytes = await readFile(path);
    // Die Datei kann zwischen stat und Lesen gewachsen sein.
    const tooLargeNow = imageSizeError(bytes.byteLength);
    if (tooLargeNow !== undefined) {
      return { ok: false, error: tooLargeNow };
    }
    const mimeType = detectImageType(bytes);
    if (mimeType === undefined) {
      return { ok: false, error: `«${input.path}» ist kein Bild. Erlaubt sind PNG, JPEG, GIF und WebP.` };
    }
    return await caller.call({
      tool: "post_image",
      input: { data: bytes.toString("base64"), mimeType, fileName: basename(path).slice(0, 200) || "bild", caption: input.caption },
    });
  } catch (error: unknown) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT") {
      return { ok: false, error: `Die Datei «${input.path}» gibt es nicht.` };
    }
    return { ok: false, error: `Die Datei «${input.path}» konnte nicht gelesen werden.` };
  }
}

/** Fehlermeldung, wenn die Datei zu gross ist; sonst `undefined`. */
function imageSizeError(sizeBytes: number): string | undefined {
  return sizeBytes > IMAGE_MAX_BYTES ? `Das Bild ist grösser als ${String(IMAGE_MAX_BYTES / 1024 / 1024)} MB.` : undefined;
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
    case "post_image":
      return `Bild gespeichert (Nachricht ${result.messageId}).`;
    case "ask_human":
      return `Antwort von ${result.author ?? "einem Menschen"}:\n${result.answer}`;
    case "read_messages":
      return JSON.stringify({ messages: result.messages.map(compactMessage), nextCursor: result.nextCursor }, null, 2);
    case "request_job":
      return `Auftrag #${String(result.jobNumber)} angelegt (ID ${result.jobId}).`;
    case "propose_plan":
      return result.status === "proposed"
        ? `Plan gespeichert (ID ${result.planId}). Er wartet auf die Freigabe durch einen Menschen im Chat.`
        : `Plan gespeichert (ID ${result.planId}) und gestartet.`;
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
    ...(message.attachments.length === 0 ? {} : { images: message.attachments.map((attachment) => attachment.fileName) }),
  };
}
