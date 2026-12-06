import { describe, expect, it } from "vitest";
import { createCodexParser, isCodexUsageLimitText } from "../src/codex-stream.js";

function lines(...entries: string[]) {
  const parser = createCodexParser();
  return entries.map((entry) => parser.parseLine(entry));
}

describe("Codex: Auswertung von codex exec --json", () => {
  it("übersetzt Sitzungsstart, Runde, Agent-Nachricht und Befehl", () => {
    const [started, turn, message, command] = lines(
      '{"type":"thread.started","thread_id":"t1"}',
      '{"type":"turn.started"}',
      '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"Fertig."}}',
      '{"type":"item.started","item":{"id":"i2","type":"command_execution","command":"ls -la","status":"in_progress"}}',
    );
    expect(started?.chunks).toEqual([{ kind: "status", text: "Sitzung gestartet." }]);
    expect(turn?.turnStarted).toBe(true);
    expect(turn?.chunks).toEqual([]);
    expect(message?.chunks).toEqual([{ kind: "text", text: "Fertig." }]);
    expect(command?.chunks).toEqual([{ kind: "tool", text: "ls -la" }]);
  });

  it("zeigt MCP-Werkzeugaufrufe als server.tool und Dateiänderungen als Werkzeug", () => {
    const [mcp, file] = lines(
      '{"type":"item.started","item":{"id":"i3","type":"mcp_tool_call","server":"orca","tool":"post_message","arguments":{}}}',
      '{"type":"item.started","item":{"id":"i4","type":"file_change","changes":[]}}',
    );
    expect(mcp?.chunks).toEqual([{ kind: "tool", text: "orca.post_message" }]);
    expect(file?.chunks).toEqual([{ kind: "tool", text: "Dateiänderung" }]);
  });

  it("liefert den Abschluss mit der letzten Agent-Nachricht als Bericht", () => {
    const parsed = lines(
      '{"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"Erster Schritt."}}',
      '{"type":"item.completed","item":{"id":"i2","type":"agent_message","text":"Alles erledigt."}}',
      '{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}',
    );
    expect(parsed[2]?.final).toEqual({ isError: false, subtype: "", text: "Alles erledigt.", numTurns: undefined });
    expect(parsed[2]?.chunks).toEqual([{ kind: "status", text: "Lauf beendet." }]);
  });

  it("meldet turn.failed als Fehler mit Abschluss", () => {
    const [failed] = lines('{"type":"turn.failed","error":{"message":"Modell nicht verfügbar"}}');
    expect(failed?.final?.isError).toBe(true);
    expect(failed?.chunks).toEqual([{ kind: "error", text: "Modell nicht verfügbar" }]);
    expect(failed?.usageLimit).toBe(false);
  });

  it("erkennt ein erreichtes Nutzungslimit in turn.failed und in Fehlermeldungen (FR-RUN-09)", () => {
    const [failed, error] = lines(
      '{"type":"turn.failed","error":{"message":"You\'ve hit your usage limit. Try again later."}}',
      '{"type":"error","message":"usage limit reached for this plan"}',
    );
    expect(failed?.usageLimit).toBe(true);
    expect(failed?.chunks[0]?.text.startsWith("Nutzungslimit erreicht:")).toBe(true);
    expect(error?.usageLimit).toBe(true);
    expect(isCodexUsageLimitText("hit your usage limit")).toBe(true);
    expect(isCodexUsageLimitText("alles gut")).toBe(false);
  });

  it("behandelt Verbindungsmeldungen als Status, andere Fehler als Fehler", () => {
    const [reconnect, other] = lines(
      '{"type":"error","message":"Reconnecting... 2/5 (stream disconnected before completion)"}',
      '{"type":"error","message":"Kaputt"}',
    );
    expect(reconnect?.chunks).toEqual([{ kind: "status", text: "Reconnecting... 2/5 (stream disconnected before completion)" }]);
    expect(reconnect?.final).toBeUndefined();
    expect(other?.chunks).toEqual([{ kind: "error", text: "Kaputt" }]);
  });

  it("gibt unbekannte Ereignisse und Item-Typen als Status mit ihrem Namen weiter", () => {
    const [event, item, broken] = lines(
      '{"type":"future.event","x":1}',
      '{"type":"item.completed","item":{"id":"i9","type":"hologram"}}',
      '{"type":"item.completed","item":"kaputt"}',
    );
    expect(event?.chunks).toEqual([{ kind: "status", text: "Ereignis «future.event»" }]);
    expect(item?.chunks).toEqual([]);
    expect(broken?.chunks).toEqual([{ kind: "status", text: "Ereignis «item.completed»" }]);
  });

  it("reicht Nicht-JSON als Text weiter und ignoriert leere Zeilen", () => {
    const [empty, text, limit] = lines("   ", "Nur Text", "Claude AI usage limit reached");
    expect(empty?.chunks).toEqual([]);
    expect(text?.chunks).toEqual([{ kind: "text", text: "Nur Text" }]);
    expect(limit?.usageLimit).toBe(true);
  });
});
