import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { type AgentSocketCall, type AgentSocketOutcome, type ChatMessage, detectImageType, IMAGE_MAX_BYTES, type ProjectFile } from "@orca/protocol";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRunnerMcpServer, describeResult, type RunnerMcpOptions } from "../src/server.js";
import type { AgentCaller } from "../src/socket-client.js";

const MESSAGE_ID = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";
const PROJECT = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

/** Fälschung des Hosts: zeichnet die Aufrufe auf und antwortet mit `outcome`. */
class RecordingCaller implements AgentCaller {
  readonly calls: AgentSocketCall[] = [];
  outcome: AgentSocketOutcome = { ok: true, result: { tool: "post_message", messageId: MESSAGE_ID } };
  /** Wird vor der Antwort aufgerufen (z. B. um wie der Host eine Datei bereitzulegen). */
  onCall: ((call: AgentSocketCall) => void) | undefined;

  call(call: AgentSocketCall): Promise<AgentSocketOutcome> {
    this.calls.push(call);
    this.onCall?.(call);
    return Promise.resolve(this.outcome);
  }
}

async function connectClient(caller: AgentCaller, options: RunnerMcpOptions = {}): Promise<{ client: Client; close: () => Promise<void> }> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createRunnerMcpServer(caller, options);
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

function textOf(result: unknown): string {
  const parsed = CallToolResultSchema.safeParse(result);
  if (!parsed.success) {
    return "";
  }
  return parsed.data.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
}

describe("Runner-MCP: Werkzeuge und Schemas", () => {
  it("stellt die hello-orca-Werkzeuge mit Eingabeschemas bereit (inkl. request_job und propose_plan)", async () => {
    const { client, close } = await connectClient(new RecordingCaller());
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(["post_message", "post_image", "ask_human", "read_messages", "request_job", "propose_plan", "retry_job", "release_job", "close_job", "close_plan", "merge_change_set", "board_read", "board_view", "board_edit", "list_files", "read_file", "write_file"]);
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get("post_message")?.inputSchema.required).toEqual(["text"]);
    expect(Object.keys(byName.get("ask_human")?.inputSchema.properties ?? {})).toEqual(["question", "mention", "options", "recommended"]);
    expect(byName.get("ask_human")?.inputSchema.required).toEqual(["question"]);
    expect(Object.keys(byName.get("read_messages")?.inputSchema.properties ?? {})).toEqual(["scope", "limit", "before", "mentionsMe"]);
    expect(byName.get("read_messages")?.inputSchema.required).toEqual(["scope"]);
    await close();
  });

  it("prüft board_edit und reicht gültige Operationen weiter", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const bad = await client.callTool({ name: "board_edit", arguments: { ops: [{ op: "create", element: { kind: "note", x: 0 } }] } });
    expect(bad.isError).toBe(true);
    expect(caller.calls).toEqual([]);
    await client.callTool({ name: "board_edit", arguments: { ops: [{ op: "add_image", path: "board/skizze.png", x: 10, y: 20 }, { op: "update", id: MESSAGE_ID, patch: { x: 5 } }] } });
    expect(caller.calls).toEqual([{ tool: "board_edit", input: { ops: [{ op: "add_image", path: "board/skizze.png", x: 10, y: 20 }, { op: "update", id: MESSAGE_ID, patch: { x: 5 } }] } }]);
    await close();
  });

  it("gibt das Bild von board_view als Bild zurück und räumt die bereitgelegte Datei weg", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-board-"));
    const staged = "11111111-2222-4333-8444-555555555555";
    writeFileSync(join(dir, staged), Buffer.from("PNG-BYTES"));
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "board_view", staged, region: { x: 0, y: 0, w: 100, h: 50 }, width: 200, height: 100 } };
    const { client, close } = await connectClient(caller, { filesDir: dir });
    const result = await client.callTool({ name: "board_view", arguments: { saveTo: join(dir, "kopie.png") } });
    const parsed = CallToolResultSchema.parse(result);
    expect(parsed.content[0]).toEqual({ type: "image", data: Buffer.from("PNG-BYTES").toString("base64"), mimeType: "image/png" });
    expect(textOf(result)).toContain("w=100");
    expect(existsSync(join(dir, staged))).toBe(false);
    expect(readFileSync(join(dir, "kopie.png"), "utf8")).toBe("PNG-BYTES");
    await close();
  });

  it("reicht post_message an den Host weiter und meldet die gespeicherte Nachricht", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "post_message", arguments: { text: "  Zwischenstand  " } });
    expect(caller.calls).toEqual([{ tool: "post_message", input: { text: "Zwischenstand" } }]);
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toBe(`Nachricht gespeichert (ID ${MESSAGE_ID}).`);
    await close();
  });

  it("liest ein Bild, erkennt den Typ an den Magic Bytes und schickt es als Base64", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-img-"));
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("rest")]);
    // Falsche Endung: massgeblich sind die Bytes.
    writeFileSync(join(dir, "shot.jpg"), png);
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "post_image", messageId: MESSAGE_ID, attachmentId: MESSAGE_ID } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "post_image", arguments: { path: join(dir, "shot.jpg"), caption: " Startseite " } });
    expect(caller.calls).toEqual([{ tool: "post_image", input: { data: png.toString("base64"), mimeType: "image/png", fileName: "shot.jpg", caption: "Startseite" } }]);
    expect(textOf(result)).toBe(`Bild gespeichert (Nachricht ${MESSAGE_ID}).`);
    await close();
  });

  it("erkennt JPEG, GIF und WebP an den Magic Bytes und lehnt anderes ab", () => {
    expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(detectImageType(Buffer.from("GIF89a....", "latin1"))).toBe("image/gif");
    expect(detectImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"))).toBe("image/webp");
    expect(detectImageType(Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1"))).toBeUndefined();
    expect(detectImageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeUndefined();
    expect(detectImageType(Buffer.alloc(0))).toBeUndefined();
  });

  it("weist eine Datei ab, die kein Bild ist, auch mit Bild-Endung", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-img-"));
    writeFileSync(join(dir, "geheim.png"), "AWS_SECRET=abc");
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "post_image", arguments: { path: join(dir, "geheim.png") } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("kein Bild");
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("weist ein zu grosses Bild, ein Verzeichnis und eine fehlende Datei ab", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-img-"));
    mkdirSync(join(dir, "ordner"));
    writeFileSync(join(dir, "gross.png"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(IMAGE_MAX_BYTES)]));
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    expect(textOf(await client.callTool({ name: "post_image", arguments: { path: join(dir, "gross.png") } }))).toContain("grösser als 4 MB");
    expect(textOf(await client.callTool({ name: "post_image", arguments: { path: join(dir, "ordner") } }))).toContain("keine Datei");
    expect(textOf(await client.callTool({ name: "post_image", arguments: { path: join(dir, "weg.png") } }))).toContain("gibt es nicht");
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("lehnt eine leere Nachricht ab, bevor etwas an den Host geht", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "post_message", arguments: { text: "   " } });
    expect(result.isError).toBe(true);
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("gibt die Antwort einer Frage als Text zurück, mit dem Namen des Antwortenden", async () => {
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "ask_human", messageId: MESSAGE_ID, answer: "Die Datei a.ts.", author: "Ada Admin" } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "ask_human", arguments: { question: "Welche Datei?", mention: "ada-admin" } });
    expect(caller.calls).toEqual([{ tool: "ask_human", input: { question: "Welche Datei?", mention: "ada-admin" } }]);
    expect(textOf(result)).toBe("Antwort von Ada Admin:\nDie Datei a.ts.");
    await close();
  });

  it("weist ein ungültiges Handle bei ask_human ab", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "ask_human", arguments: { question: "Hallo?", mention: "Kein Handle!" } });
    expect(result.isError).toBe(true);
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("setzt beim Chatverlauf die Vorgaben (limit 20, nur Hauptkanal-Filter aus) und gibt die Seite als JSON zurück", async () => {
    const caller = new RecordingCaller();
    const message: ChatMessage = {
      id: MESSAGE_ID,
      projectId: PROJECT,
      threadId: null,
      chatId: null,
      kind: "human",
      authorUserId: null,
      authorName: "Ada",
      authorAgentId: null,
      body: "Bitte prüfen",
      mentions: [],
      jobId: null,
      question: null,
      planId: null,
      attachments: [],
      files: [],
      createdAt: "2026-12-06T10:00:00.000Z",
    };
    caller.outcome = { ok: true, result: { tool: "read_messages", messages: [message], nextCursor: "41" } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "read_messages", arguments: { scope: "main" } });
    expect(caller.calls).toEqual([{ tool: "read_messages", input: { scope: "main", limit: 20, mentionsMe: false } }]);
    const parsed: unknown = JSON.parse(textOf(result));
    expect(parsed).toEqual({
      messages: [{ id: MESSAGE_ID, kind: "human", author: "Ada", createdAt: "2026-12-06T10:00:00.000Z", threadId: null, body: "Bitte prüfen" }],
      nextCursor: "41",
    });
    await close();
  });

  it("begrenzt das Limit auf 100 und lehnt einen unbekannten Bereich ab", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    expect((await client.callTool({ name: "read_messages", arguments: { scope: "thread", limit: 500 } })).isError).toBe(true);
    expect((await client.callTool({ name: "read_messages", arguments: { scope: "projekt" } })).isError).toBe(true);
    expect(caller.calls).toEqual([]);
    await close();
  });

  it("macht einen Fehler des Hosts zu einer Werkzeugantwort mit isError und der deutschen Meldung", async () => {
    const caller = new RecordingCaller();
    caller.outcome = { ok: false, error: "Es wartet bereits eine Frage auf Antwort." };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "ask_human", arguments: { question: "Noch eine?" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("Es wartet bereits eine Frage auf Antwort.");
    await close();
  });

  it("beschreibt jedes Ergebnis lesbar", () => {
    expect(describeResult({ tool: "post_message", messageId: MESSAGE_ID })).toBe(`Nachricht gespeichert (ID ${MESSAGE_ID}).`);
    expect(describeResult({ tool: "ask_human", messageId: MESSAGE_ID, answer: "Ja", author: null })).toBe("Antwort von einem Menschen:\nJa");
  });
});

describe("Runner-MCP: request_job und propose_plan (FR-MCP-04, FR-KOOR-03)", () => {
  it("reicht request_job an den Host weiter und meldet Job-Nummer und ID", async () => {
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "request_job", jobId: MESSAGE_ID, jobNumber: 7 } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "request_job", arguments: { target: "grafik", instruction: "Ein Sprite", dependsOnCurrent: true } });
    expect(caller.calls).toEqual([{ tool: "request_job", input: { target: "grafik", instruction: "Ein Sprite", dependsOnCurrent: true } }]);
    expect(textOf(result)).toBe(`Auftrag #7 angelegt (ID ${MESSAGE_ID}).`);
    await close();
  });

  it("reicht retry_job mit angepasstem Auftrag an den Host weiter", async () => {
    const caller = new RecordingCaller();
    caller.outcome = { ok: true, result: { tool: "retry_job", jobId: MESSAGE_ID, jobNumber: 9 } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "retry_job", arguments: { job: 7, instruction: "Erst sprite.png anlegen" } });
    expect(caller.calls).toEqual([{ tool: "retry_job", input: { job: 7, instruction: "Erst sprite.png anlegen" } }]);
    expect(textOf(result)).toBe(`Neuer Versuch von #9 angelegt (ID ${MESSAGE_ID}).`);
    await close();
  });

  it("weist ein ungültiges Ziel bei request_job ab, ohne den Host zu fragen", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({ name: "request_job", arguments: { target: "Grafik Team", instruction: "x" } });
    expect(caller.calls).toEqual([]);
    expect(result.isError).toBe(true);
    await close();
  });

  it("weist einen Plan mit Zyklus ab, ohne den Host zu fragen, und nennt den Grund auf Deutsch", async () => {
    const caller = new RecordingCaller();
    const { client, close } = await connectClient(caller);
    const plan = {
      summary: "Zyklisch",
      tasks: [
        { key: "a", target: "code", instruction: "a", dependsOn: ["b"] },
        { key: "b", target: "code", instruction: "b", dependsOn: ["a"] },
      ],
    };
    const result = await client.callTool({ name: "propose_plan", arguments: plan });
    expect(caller.calls).toEqual([]);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Zyklus");
    await close();
  });

  it("reicht einen gültigen Plan an den Host weiter", async () => {
    const caller = new RecordingCaller();
    const planId = "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a";
    caller.outcome = { ok: true, result: { tool: "propose_plan", planId, status: "proposed" } };
    const { client, close } = await connectClient(caller);
    const result = await client.callTool({
      name: "propose_plan",
      arguments: { summary: "Grafik und Code", tasks: [{ key: "sprite", target: "grafik", instruction: "Sprite malen", dependsOn: [] }, { key: "code", target: "code", instruction: "Einbauen", dependsOn: ["sprite"] }] },
    });
    expect(caller.calls[0]).toMatchObject({ tool: "propose_plan", input: { summary: "Grafik und Code" } });
    expect(textOf(result)).toContain("wartet auf die Freigabe");
    await close();
  });

  it("beschreibt die Ergebnisse der beiden Werkzeuge", () => {
    expect(describeResult({ tool: "propose_plan", planId: MESSAGE_ID, status: "executing" })).toContain("gestartet");
    expect(describeResult({ tool: "request_job", jobId: MESSAGE_ID, jobNumber: 3 })).toBe(`Auftrag #3 angelegt (ID ${MESSAGE_ID}).`);
  });

  describe("Ablage", () => {
    const STAGED = "5f0c3a1e-2b4d-4e6f-8a9b-0c1d2e3f4a5b";
    const file = (path: string): ProjectFile => ({
      id: MESSAGE_ID,
      projectId: PROJECT,
      path,
      mimeType: "text/markdown; charset=utf-8",
      sizeBytes: 7,
      sha256: "0".repeat(64),
      updatedBy: { kind: "agent", jobId: null, jobNumber: 4, name: "Agent art-director" },
      createdAt: "2026-12-07T10:00:00.000Z",
      updatedAt: "2026-12-07T10:00:00.000Z",
    });

    function dirs(): { filesDir: string; work: string; cleanup: () => void } {
      const root = mkdtempSync(join(tmpdir(), "orca-mcp-"));
      return {
        filesDir: mkdtempSync(join(root, "files-")),
        work: mkdtempSync(join(root, "work-")),
        cleanup: () => {
          rmSync(root, { recursive: true, force: true });
        },
      };
    }

    it("write_file legt die Datei bereit, ruft den Host mit dem Namen auf und räumt danach auf", async () => {
      const { filesDir, work, cleanup } = dirs();
      writeFileSync(join(work, "notiz.md"), "# Hallo");
      const caller = new RecordingCaller();
      let stagedContent = "";
      caller.onCall = (call) => {
        if (call.tool === "write_file") {
          stagedContent = readFileSync(join(filesDir, call.input.staged), "utf8");
        }
      };
      caller.outcome = { ok: true, result: { tool: "write_file", file: file("notizen/notiz.md") } };
      const { client, close } = await connectClient(caller, { filesDir, cwd: work });
      const result = await client.callTool({ name: "write_file", arguments: { path: "notizen/notiz.md", source: "notiz.md" } });
      expect(textOf(result)).toBe("Datei «notizen/notiz.md» in der Ablage gespeichert (7 Byte, text/markdown; charset=utf-8, zuletzt von Agent art-director (Job #4)).");
      expect(caller.calls).toHaveLength(1);
      const [call] = caller.calls;
      expect(call?.tool === "write_file" ? call.input.path : undefined).toBe("notizen/notiz.md");
      expect(call?.tool === "write_file" ? call.input.staged : undefined).toMatch(/^[0-9a-f-]{36}$/);
      expect(stagedContent).toBe("# Hallo");
      expect(readdirSync(filesDir)).toEqual([]);
      await close();
      cleanup();
    });

    it("write_file meldet eine fehlende Quelle und einen ungültigen Pfad ohne den Host zu fragen", async () => {
      const { filesDir, work, cleanup } = dirs();
      const caller = new RecordingCaller();
      const { client, close } = await connectClient(caller, { filesDir, cwd: work });
      const missing = await client.callTool({ name: "write_file", arguments: { path: "a.txt", source: "fehlt.txt" } });
      expect(missing.isError).toBe(true);
      expect(textOf(missing)).toBe(`Die Datei «${join(work, "fehlt.txt")}» gibt es nicht.`);
      const invalid = await client.callTool({ name: "write_file", arguments: { path: "../a.txt", source: "fehlt.txt" } });
      expect(invalid.isError).toBe(true);
      expect(caller.calls).toEqual([]);
      await close();
      cleanup();
    });

    it("read_file kopiert die bereitgelegte Datei ans Ziel", async () => {
      const { filesDir, work, cleanup } = dirs();
      const caller = new RecordingCaller();
      caller.onCall = () => {
        writeFileSync(join(filesDir, STAGED), "# Hallo");
      };
      caller.outcome = { ok: true, result: { tool: "read_file", file: file("notizen/notiz.md"), staged: STAGED } };
      const { client, close } = await connectClient(caller, { filesDir, cwd: work });
      const result = await client.callTool({ name: "read_file", arguments: { path: "notizen/notiz.md", target: "kopie/notiz.md" } });
      expect(textOf(result)).toContain(`liegt jetzt in ${join(work, "kopie/notiz.md")}.`);
      expect(readFileSync(join(work, "kopie/notiz.md"), "utf8")).toBe("# Hallo");
      expect(readdirSync(filesDir)).toEqual([]);
      await close();
      cleanup();
    });

    it("meldet eine fehlende Ablage, wenn der Runner keinen Bereitstellungsordner hat", async () => {
      const caller = new RecordingCaller();
      const { client, close } = await connectClient(caller);
      const result = await client.callTool({ name: "read_file", arguments: { path: "a.txt" } });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toMatch(/^Die Ablage ist in diesem Runner nicht verfügbar/);
      await close();
    });

    it("beschreibt eine Liste als JSON", () => {
      const text = describeResult({ tool: "list_files", files: [file("a.md")] });
      expect(JSON.parse(text)).toEqual([{ path: "a.md", size: 7, type: "text/markdown; charset=utf-8", by: "Agent art-director (Job #4)", updatedAt: "2026-12-07T10:00:00.000Z" }]);
      expect(describeResult({ tool: "list_files", files: [] })).toMatch(/^Die Ablage ist leer/);
    });
  });
});
