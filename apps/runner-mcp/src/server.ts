import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  type AgentSocketOutcome,
  type AgentSocketResult,
  AskHumanFields,
  AskHumanInput,
  BOARD_OPS_MAX,
  boardAuthorLabel,
  BoardEditInput,
  BoardReadInput,
  BoardViewToolInput,
  type ChatMessage,
  detectImageType,
  IMAGE_MAX_BYTES,
  ListFilesInput,
  MemoryWriteInput,
  PostImageToolInput,
  PostMessageInput,
  type ProjectFile,
  ReadFileToolInput,
  WriteFileToolInput,
  ProposePlanInput,
  ReadMessagesInput,
  RequestJobInput,
  ClosePlanInput,
  CloseJobInput,
  MergeChangeSetInput,
  ReleaseJobInput,
  RetryJobInput,
} from "@orca/protocol";
import type { AgentCaller } from "./socket-client.js";
import { z } from "zod";

/** Name des Servers, wie Claude ihn in `mcp__<name>__<tool>` sieht (siehe `ORCA_MCP_SERVER` im Host). */
export const RUNNER_MCP_NAME = "orca";
export const RUNNER_MCP_VERSION = "0.1.0";

/** Ordner unter /tmp, in den `read_file` ohne Zielangabe schreibt. */
export const DEFAULT_READ_DIR = join(tmpdir(), "orca-ablage");

/** Gruppen von Werkzeugen, die Plugins des Harness ein- oder ausschalten. */
export type ToolGroup = "scratchpad" | "board" | "memory";

const TOOL_GROUPS: Readonly<Record<string, ToolGroup>> = {
  list_files: "scratchpad",
  read_file: "scratchpad",
  write_file: "scratchpad",
  board_read: "board",
  board_view: "board",
  board_edit: "board",
  memory_write: "memory",
};

/** Liest `ORCA_MCP_GROUPS` (kommagetrennt); ohne Angabe (alte Konfigurationen) gelten Ablage und Board als an, das Gedächtnis als aus. */
export function parseToolGroups(value: string | undefined): readonly ToolGroup[] {
  if (value === undefined) {
    return ["scratchpad", "board"];
  }
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry): entry is ToolGroup => entry === "scratchpad" || entry === "board" || entry === "memory");
}

export interface RunnerMcpOptions {
  /** Welche Werkzeug-Gruppen angeboten werden (`ORCA_MCP_GROUPS`); ohne Angabe Ablage und Board. */
  readonly groups?: readonly ToolGroup[] | undefined;
  /** Bereitstellungsordner der Ablage im Container (`ORCA_MCP_FILES_DIR`); ohne Angabe ist die Ablage nicht verfügbar. */
  readonly filesDir?: string | undefined;
  /** Basis für relative Pfade (Arbeitsverzeichnis des Agents). */
  readonly cwd?: string;
}

/**
 * Der MCP-Server des Runners (FR-MCP-01): stellt Claude die hello-orca-Werkzeuge bereit. Er hält keine Zugangsdaten und keinen
 * Zustand; jeder Aufruf wird über `caller` an den Host weitergereicht. Die Eingabeschemas sind dieselben Zod-Schemas wie im
 * Protokoll, damit Host, Server und dieser MCP-Server dieselbe Form haben.
 *
 * Für die Ablage kopiert der MCP-Server Dateien zwischen dem Container und dem Bereitstellungsordner (`filesDir`, ein
 * Mount des Hosts); der Host überträgt sie per HTTP. Die Bytes gehen nie durch den Socket.
 */
export function createRunnerMcpServer(caller: AgentCaller, options: RunnerMcpOptions = {}): McpServer {
  const cwd = options.cwd ?? process.cwd();
  const server = new McpServer({ name: RUNNER_MCP_NAME, version: RUNNER_MCP_VERSION });
  /** Werkzeuge, die zu einer Gruppe gehören; nach dem Registrieren werden die Gruppen ausgeschaltet, die das Plugin nicht anbietet. */
  const tools = new Map<string, RegisteredTool>();

  server.registerTool(
    "post_message",
    {
      title: "Nachricht schreiben",
      description: "Schreibt eine Nachricht in den Thread dieses Auftrags im hello-orca-Chat. Für Zwischenstände und Ergebnisse, die Menschen sehen sollen.",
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
        "Stellt den Menschen des Projekts eine Frage und wartet auf die Antwort. Die Frage erscheint im Thread dieses Auftrags und im Hauptchat; beantwortet wird sie an einer der beiden Stellen. Mit options gibst du 2 bis 4 Antworten vor (label: kurzer Titel, höchstens 80 Zeichen; description: ein Satz, was dann geschieht), mit recommended den Index (ab 0) der Option, die du empfiehlst. Menschen können trotzdem frei antworten. Die Antwort (gewählte Option und/oder freier Text) kommt als Ergebnis dieses Werkzeugs zurück. Nur nutzen, wenn du ohne Antwort nicht weiterarbeiten kannst, z. B. bei einer Entscheidung, die das Ziel ändert.",
      inputSchema: AskHumanFields.shape,
    },
    async (input) => {
      const parsed = AskHumanInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "ask_human", input: parsed.data }));
    },
  );

  server.registerTool(
    "read_messages",
    {
      title: "Chatverlauf lesen",
      description:
        "Liest Nachrichten des Projekts: scope \"thread\" den Thread dieses Auftrags, scope \"main\" den Chat, aus dem der Auftrag kommt (Hauptchat oder eigener Chat, bei einem Fork samt übernommenem Verlauf). Mit mentionsMe nur Nachrichten, die dich erwähnen. Mit before weitere, ältere Seiten. Nur bei Bedarf nutzen.",
      inputSchema: ReadMessagesInput.shape,
    },
    async (input) => toToolResult(await caller.call({ tool: "read_messages", input })),
  );

  server.registerTool(
    "request_job",
    {
      title: "Auftrag an ein Team",
      description:
        "Beauftragt ein anderes Team oder einen anderen Agent des Projekts (target: Handle ohne @). title ist ein kurzer Titel für Menschen (höchstens 60 Zeichen, z. B. «Konflikt in PR 116 lösen»), instruction der gegliederte Auftrag in Markdown. Der Auftrag läuft als eigener Job und gehört dem Menschen, der den aktuellen Auftrag ausgelöst hat. Mit dependsOnCurrent startet er erst, wenn dein Auftrag erfolgreich war. Höchstens 10 Aufträge je Job, höchstens 3 Stufen.",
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
        "Nur für den Koordinator: schlägt dem Projekt einen Plan vor. tasks sind 1 bis 20 Teilaufgaben mit eindeutigem key, target (Handle eines Teams oder Agents), title (kurzer Titel für Menschen, höchstens 60 Zeichen), instruction (gegliedert in Markdown), optional repositories und dependsOn (Schlüssel der Vorgänger, ohne Zyklen). Der Plan wird im Chat gezeigt und nach der Freigabe durch einen Menschen ausgeführt.",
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

  server.registerTool(
    "retry_job",
    {
      title: "Fehlgeschlagenen Job neu starten",
      description:
        "Nur für den Koordinator: startet einen fehlgeschlagenen oder abgebrochenen Job neu (job: Nummer ohne #). Mit instruction ersetzt du den Auftrag durch einen angepassten (z. B. mit Hinweis auf die Fehlerursache), mit target gibst du ihn an ein anderes Team oder einen anderen Agent. Der neue Versuch arbeitet auf demselben Branch; Jobs und Plan-Schritte, die auf den alten Job warten, warten danach auf den neuen.",
      inputSchema: RetryJobInput.shape,
    },
    async (input) => {
      const parsed = RetryJobInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "retry_job", input: parsed.data }));
    },
  );

  server.registerTool(
    "release_job",
    {
      title: "Wartenden Job freigeben",
      description:
        "Nur für den Koordinator: Ein wartender Job (job) hängt an einem fehlgeschlagenen Vorgänger, dessen Arbeit inzwischen ein anderer Job erledigt hat oder die nicht mehr nötig ist. from nennt den Vorgänger (ohne Angabe alle fehlgeschlagenen und abgebrochenen), replaceWith den Job, auf dem er stattdessen aufbauen soll. Danach wird der Job wieder eingeplant.",
      inputSchema: ReleaseJobInput.shape,
    },
    async (input) => {
      const parsed = ReleaseJobInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "release_job", input: parsed.data }));
    },
  );

  server.registerTool(
    "close_job",
    {
      title: "Job schliessen",
      description:
        "Nur für den Koordinator: schliesst einen Job, dessen Arbeit erledigt, durch einen anderen Job ersetzt oder nicht mehr nötig ist, ohne ihn neu zu starten (job: Nummer ohne #, reason: ein Satz für Menschen, z. B. «Durch #27 ersetzt, PR #112 ist gemergt.»). Läuft oder wartet der Job noch, wird er abgebrochen. Fehlgeschlagene und abgebrochene Jobs sowie erfolgreiche mit offenem Change Set (z. B. Konflikt) gelten danach als erledigt und werden nicht mehr automatisch gemergt. Das Ergebnis nennt Jobs, die auf ihn warten: Die gibst du mit release_job frei oder schliesst sie ebenfalls.",
      inputSchema: CloseJobInput.shape,
    },
    async (input) => {
      const parsed = CloseJobInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "close_job", input: parsed.data }));
    },
  );

  server.registerTool(
    "close_plan",
    {
      title: "Plan schliessen",
      description:
        "Nur für den Koordinator: schliesst einen Plan, dessen Arbeit auf anderem Weg erledigt oder überholt ist, z. B. einen Plan auf «fehlgeschlagen», obwohl alle Teile anders erledigt sind (plan: Nummer des Koordinator-Jobs, der den Plan vorgeschlagen hat, ohne #; reason: ein Satz für Menschen). Offene, wartende und fehlgeschlagene Teilaufgaben werden mit geschlossen (laufende abgebrochen), erfolgreiche bleiben. Nichts wird neu gestartet.",
      inputSchema: ClosePlanInput.shape,
    },
    async (input) => {
      const parsed = ClosePlanInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "close_plan", input: parsed.data }));
    },
  );

  server.registerTool(
    "merge_change_set",
    {
      title: "Change Set mergen",
      description:
        "Nur für den Koordinator: gibt das offene Change Set (Pull Requests) eines Jobs frei und lässt es mergen (job: Nummer ohne #, reason: ein Satz für Menschen, warum). Erlaubt, wenn «Automatisch mergen» im Projekt an ist oder ein Mensch, der freigeben darf, dich beauftragt hat. Konflikte, rote oder laufende Checks lehnt hello-orca ab. Das Ergebnis des Merges meldet hello-orca im Thread des Jobs.",
      inputSchema: MergeChangeSetInput.shape,
    },
    async (input) => {
      const parsed = MergeChangeSetInput.safeParse(input);
      if (!parsed.success) {
        return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
      }
      return toToolResult(await caller.call({ tool: "merge_change_set", input: parsed.data }));
    },
  );

  tools.set(
    "board_read",
    server.registerTool(
    "board_read",
      {
        title: "Board lesen",
        description:
          "Liest das Board (Kreativboard) des Projekts: alle Elemente als JSON mit id, kind, Position (Weltkoordinaten in Pixeln, y nach unten), Inhalt und wer sie erstellt bzw. zuletzt geändert hat (Mensch oder Agent), dazu die letzten Änderungen. Elementarten: stroke (Freihand, points relativ zu x/y), shape (rect/ellipse/line/arrow, w/h), text, note (Haftnotiz), image (Bild aus der Ablage), comment (Kommentar mit Antworten).",
        inputSchema: BoardReadInput.shape,
      },
      async () => toToolResult(await caller.call({ tool: "board_read", input: {} })),
  ),
  );

  tools.set(
    "board_view",
    server.registerTool(
    "board_view",
      {
        title: "Board ansehen",
        description:
          "Zeigt das Board des Projekts als Bild (PNG). Ohne Angabe das ganze Board; mit region {x, y, w, h} einen Ausschnitt in Weltkoordinaten, mit elementIds die Umgebung dieser Elemente. Kommentare erscheinen als Nadeln K1, K2 … Mit saveTo wird das PNG zusätzlich unter diesem Pfad im Container gespeichert.",
        inputSchema: BoardViewToolInput.shape,
      },
      async (input) => viewBoard(caller, options.filesDir, cwd, input),
  ),
  );

  tools.set(
    "board_edit",
    server.registerTool(
    "board_edit",
      {
        title: "Board bearbeiten",
        description: BOARD_EDIT_DESCRIPTION,
        inputSchema: { ops: z.array(z.record(z.string(), z.unknown())).min(1).max(BOARD_OPS_MAX).describe("Operationen, siehe Beschreibung") },
      },
      async (input) => {
        const parsed = BoardEditInput.safeParse(input);
        if (!parsed.success) {
          return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" ").slice(0, 1900) });
        }
        return toToolResult(await caller.call({ tool: "board_edit", input: parsed.data }));
      },
  ),
  );

  tools.set(
    "memory_write",
    server.registerTool(
      "memory_write",
      {
        title: "Projektgedächtnis schreiben",
        description:
          "Ersetzt das Projektgedächtnis: Notizen, die jeder Job dieses Projekts im Prompt bekommt (Entscheidungen, Konventionen, Stolpersteine, Befehle). Schreib den ganzen Text neu; lies den aktuellen Stand im Abschnitt «Projektgedächtnis» des Prompts, übernimm, was gilt, und lösche Überholtes. Nur der Koordinator.",
        inputSchema: MemoryWriteInput.shape,
      },
      async (input) => toToolResult(await caller.call({ tool: "memory_write", input })),
    ),
  );

  tools.set(
    "list_files",
    server.registerTool(
    "list_files",
      {
        title: "Ablage anzeigen",
        description:
          "Listet die Dateien der Ablage des Projekts: ein gemeinsamer Dateispeicher aller Agents und Menschen des Projekts (z. B. Entwürfe, Bilder, Notizen, Ergebnisse für andere Teams). Mit prefix nur einen Ordner, z. B. \"entwuerfe/\".",
        inputSchema: ListFilesInput.shape,
      },
      async (input) => toToolResult(await caller.call({ tool: "list_files", input })),
  ),
  );

  tools.set(
    "read_file",
    server.registerTool(
    "read_file",
      {
        title: "Datei aus der Ablage holen",
        description: `Holt eine Datei der Ablage des Projekts in den Container. path ist der Pfad in der Ablage; target optional der Zielpfad im Container (ohne Angabe unter ${DEFAULT_READ_DIR}/<path>). Danach kannst du die Datei mit deinen normalen Werkzeugen lesen.`,
        inputSchema: ReadFileToolInput.shape,
      },
      async (input) => readFromStore(caller, options.filesDir, cwd, input),
  ),
  );

  tools.set(
    "write_file",
    server.registerTool(
    "write_file",
      {
        title: "Datei in der Ablage ablegen",
        description:
          "Legt eine Datei aus dem Container in der Ablage des Projekts ab, damit andere Agents und Menschen sie sehen. source ist die Datei im Container (absolut oder relativ zum Arbeitsverzeichnis), path der Pfad in der Ablage (z. B. \"entwuerfe/logo-v2.png\"); eine bestehende Datei mit diesem Pfad wird ersetzt. Ordner entstehen automatisch.",
        inputSchema: WriteFileToolInput.shape,
      },
      async (input) => toToolResult(await writeToStore(caller, options.filesDir, cwd, input)),
  ),
  );

  const enabled = new Set<ToolGroup>(options.groups ?? ["scratchpad", "board"]);
  for (const [name, tool] of tools) {
    const group = TOOL_GROUPS[name];
    if (group !== undefined && !enabled.has(group)) {
      tool.disable();
    }
  }
  return server;
}

/** Beschreibung von `board_edit` mit den Formen der Operationen (das Eingabeschema bleibt bewusst einfach). */
const BOARD_EDIT_DESCRIPTION = [
  "Ändert das Board (Kreativboard) des Projekts. ops ist eine Liste von Operationen, die zusammen oder gar nicht gelten. Koordinaten sind Weltkoordinaten in Pixeln (y nach unten), Farben #rrggbb.",
  "- {op:\"create\", element:{kind:\"note\", x, y, w, h, text, color}} Haftnotiz (Farben z. B. #fff3bf, #d3f9d8, #d0ebff)",
  "- {op:\"create\", element:{kind:\"text\", x, y, text, fontSize, color, w?}} Text (w = Umbruchbreite oder null)",
  "- {op:\"create\", element:{kind:\"shape\", shape:\"rect\"|\"ellipse\"|\"line\"|\"arrow\", x, y, w, h, color, size, fill?}} Form; Linie/Pfeil von (x,y) nach (x+w,y+h)",
  "- {op:\"create\", element:{kind:\"stroke\", x, y, points:[[dx,dy],...], color, size}} Freihand-Strich",
  "- {op:\"create\", element:{kind:\"comment\", x, y, text}} Kommentar an eine Stelle",
  "- {op:\"add_image\", path, x, y, w?} Bild aus der Ablage (vorher mit write_file ablegen); Höhe nach Seitenverhältnis",
  "- {op:\"update\", id, patch:{x?, y?, w?, h?, text?, color?, fill?, size?, fontSize?, resolved?, z?:\"front\"|\"back\"}} verschieben, ändern, nach vorne/hinten",
  "- {op:\"delete\", id} löschen",
  "- {op:\"reply\", id, text} auf einen Kommentar antworten",
  "Lies das Board vorher mit board_read und prüfe das Ergebnis mit board_view. Lösche oder überschreibe Arbeit von Menschen nur, wenn sie darum gebeten haben.",
].join("\n");

/** Holt das Bild des Boards, gibt es Claude als Bild zurück und speichert es auf Wunsch im Container. */
async function viewBoard(caller: AgentCaller, filesDir: string | undefined, cwd: string, input: BoardViewToolInput): Promise<CallToolResult> {
  const parsed = BoardViewToolInput.safeParse(input);
  if (!parsed.success) {
    return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
  }
  if (filesDir === undefined) {
    return toToolResult({ ok: false, error: FILES_UNAVAILABLE });
  }
  const { saveTo, ...view } = parsed.data;
  const outcome = await caller.call({ tool: "board_view", input: view });
  if (!outcome.ok || outcome.result.tool !== "board_view") {
    return toToolResult(outcome);
  }
  const stagedPath = join(filesDir, outcome.result.staged);
  try {
    const bytes = await readFile(stagedPath);
    let saved = "";
    if (saveTo !== undefined) {
      const target = isAbsolute(saveTo) ? saveTo : resolve(cwd, saveTo);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(stagedPath, target);
      saved = ` Gespeichert unter ${target}.`;
    }
    const region = outcome.result.region;
    return {
      content: [
        { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
        {
          type: "text",
          text: `Ausschnitt x=${String(Math.round(region.x))}, y=${String(Math.round(region.y))}, w=${String(Math.round(region.w))}, h=${String(Math.round(region.h))} (Weltkoordinaten), Bild ${String(outcome.result.width)}×${String(outcome.result.height)} Pixel.${saved}`,
        },
      ],
    };
  } catch (error: unknown) {
    return toToolResult({ ok: false, error: `Das Bild des Boards konnte nicht gelesen werden: ${errorText(error)}` });
  } finally {
    await rm(stagedPath, { force: true });
  }
}

const FILES_UNAVAILABLE = "Die Ablage ist in diesem Runner nicht verfügbar. Der Runner muss mit einer aktuellen Version von orca-host neu gestartet werden.";

async function writeToStore(caller: AgentCaller, filesDir: string | undefined, cwd: string, input: WriteFileToolInput): Promise<AgentSocketOutcome> {
  const parsed = WriteFileToolInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") };
  }
  if (filesDir === undefined) {
    return { ok: false, error: FILES_UNAVAILABLE };
  }
  const source = isAbsolute(parsed.data.source) ? parsed.data.source : resolve(cwd, parsed.data.source);
  try {
    if (!(await stat(source)).isFile()) {
      return { ok: false, error: `«${source}» ist keine Datei.` };
    }
  } catch {
    return { ok: false, error: `Die Datei «${source}» gibt es nicht.` };
  }
  const staged = randomUUID();
  const stagedPath = join(filesDir, staged);
  try {
    await copyFile(source, stagedPath);
  } catch (error: unknown) {
    return { ok: false, error: `Die Datei konnte nicht bereitgelegt werden: ${errorText(error)}` };
  }
  const outcome = await caller.call({ tool: "write_file", input: { path: parsed.data.path, staged } });
  // Der Host entfernt die Datei nach dem Upload; bei einem Abbruch räumt der MCP-Server auf.
  await rm(stagedPath, { force: true });
  return outcome;
}

async function readFromStore(caller: AgentCaller, filesDir: string | undefined, cwd: string, input: ReadFileToolInput): Promise<CallToolResult> {
  const parsed = ReadFileToolInput.safeParse(input);
  if (!parsed.success) {
    return toToolResult({ ok: false, error: parsed.error.issues.map((issue) => issue.message).join(" ") });
  }
  if (filesDir === undefined) {
    return toToolResult({ ok: false, error: FILES_UNAVAILABLE });
  }
  const outcome = await caller.call({ tool: "read_file", input: { path: parsed.data.path } });
  if (!outcome.ok || outcome.result.tool !== "read_file") {
    return toToolResult(outcome);
  }
  const stagedPath = join(filesDir, outcome.result.staged);
  const requested = parsed.data.target;
  const target = requested === undefined ? join(DEFAULT_READ_DIR, ...parsed.data.path.split("/")) : isAbsolute(requested) ? requested : resolve(cwd, requested);
  try {
    await mkdir(dirname(target), { recursive: true });
    await copyFile(stagedPath, target);
  } catch (error: unknown) {
    return toToolResult({ ok: false, error: `Die Datei konnte nicht nach «${target}» geschrieben werden: ${errorText(error)}` });
  } finally {
    await rm(stagedPath, { force: true });
  }
  return { content: [{ type: "text", text: `Datei «${outcome.result.file.path}» (${describeFile(outcome.result.file)}) liegt jetzt in ${target}.` }] };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Liest die Bilddatei, prüft Grösse und Typ (an den Magic Bytes) und schickt sie als Base64 an den Host. */
async function postImage(caller: AgentCaller, input: PostImageToolInput): Promise<AgentSocketOutcome> {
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
export function toToolResult(outcome: AgentSocketOutcome): CallToolResult {
  if (!outcome.ok) {
    return { isError: true, content: [{ type: "text", text: outcome.error }] };
  }
  return { content: [{ type: "text", text: describeResult(outcome.result) }] };
}

/** Lesbarer Text zum Ergebnis eines Werkzeugs; `read_messages` liefert JSON, damit Claude die Felder genau sieht. */
export function describeResult(result: AgentSocketResult): string {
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
    case "retry_job":
      return `Neuer Versuch von #${String(result.jobNumber)} angelegt (ID ${result.jobId}).`;
    case "release_job":
      return result.waitingFor.length === 0
        ? `Job #${String(result.jobNumber)} wartet auf nichts mehr und wird eingeplant.`
        : `Job #${String(result.jobNumber)} wartet jetzt noch auf ${result.waitingFor.map((number) => `#${String(number)}`).join(", ")}.`;
    case "close_job": {
      const done = result.cancelled ? `Job #${String(result.jobNumber)} abgebrochen und geschlossen.` : `Job #${String(result.jobNumber)} geschlossen.`;
      return result.blockedJobs.length === 0
        ? done
        : `${done} Auf ihn warten noch ${result.blockedJobs.map((number) => `#${String(number)}`).join(", ")}: mit release_job freigeben oder ebenfalls schliessen.`;
    }
    case "close_plan":
      return result.closedJobs.length === 0
        ? `Plan von #${String(result.plan)} geschlossen.`
        : `Plan von #${String(result.plan)} geschlossen, mit ${result.closedJobs.map((number) => `#${String(number)}`).join(", ")}.`;
    case "merge_change_set":
      return `Merge von Change Set #${String(result.jobNumber)} gestartet. Das Ergebnis meldet hello-orca im Thread des Jobs.`;
    case "memory_write":
      return `Projektgedächtnis gespeichert (${String(result.chars)} Zeichen).`;
    case "list_files":
      return result.files.length === 0
        ? "Die Ablage ist leer (oder enthält unter diesem Präfix nichts)."
        : JSON.stringify(result.files.map((file) => ({ path: file.path, size: file.sizeBytes, type: file.mimeType, by: authorOf(file), updatedAt: file.updatedAt })), null, 2);
    case "read_file":
      return `Datei «${result.file.path}» bereitgelegt (${describeFile(result.file)}).`;
    case "write_file":
      return `Datei «${result.file.path}» in der Ablage gespeichert (${describeFile(result.file)}).`;
    case "board_read":
      return JSON.stringify(
        {
          version: result.board.version,
          elements: result.board.elements.map((element) => ({ id: element.id, ...element.data, createdBy: boardAuthorLabel(element.createdBy), updatedBy: boardAuthorLabel(element.updatedBy) })),
          recentChanges: result.board.events.slice(0, 20).map((event) => ({ action: event.action, kind: event.kind, elementId: event.elementId, by: boardAuthorLabel(event.actor), at: event.createdAt })),
        },
        null,
        1,
      );
    case "board_view":
      return "Bild des Boards bereitgelegt.";
    case "board_edit":
      return `Board geändert (Version ${String(result.result.version)}). ${result.result.elements.length > 0 ? `Elemente: ${result.result.elements.map((element) => `${element.data.kind} ${element.id}`).join(", ")}.` : ""}${result.result.deleted.length > 0 ? ` Gelöscht: ${result.result.deleted.join(", ")}.` : ""}`;
  }
}

function authorOf(file: ProjectFile): string {
  return file.updatedBy.kind === "agent" ? `${file.updatedBy.name} (Job #${String(file.updatedBy.jobNumber)})` : file.updatedBy.name;
}

function describeFile(file: ProjectFile): string {
  return `${String(file.sizeBytes)} Byte, ${file.mimeType}, zuletzt von ${authorOf(file)}`;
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
    // Angehängte Dateien liegen in der Ablage; `read_file` mit diesem Pfad holt sie.
    ...(message.files.length === 0 ? {} : { files: message.files.map((file) => ({ path: file.path, type: file.mimeType, size: file.sizeBytes })) }),
  };
}
