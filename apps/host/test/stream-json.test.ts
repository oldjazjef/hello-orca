import { describe, expect, it } from "vitest";
import { isUsageLimitText, LineSplitter, parseStreamLine, summarizeToolInput } from "../src/stream-json.js";

describe("parseStreamLine", () => {
  it("übersetzt Sitzungsstart, Text und Werkzeugaufruf", () => {
    expect(parseStreamLine('{"type":"system","subtype":"init","session_id":"s1"}').chunks).toEqual([{ kind: "status", text: "Sitzung gestartet." }]);
    expect(
      parseStreamLine('{"type":"assistant","message":{"content":[{"type":"text","text":"Ich prüfe die Datei."},{"type":"tool_use","name":"Read","input":{"file_path":"a.ts"}}]}}').chunks,
    ).toEqual([
      { kind: "text", text: "Ich prüfe die Datei." },
      { kind: "tool", text: 'Read {"file_path":"a.ts"}' },
    ]);
  });

  it("meldet den Abschluss als Ergebnis und Status; Fehler als Fehler-Chunk", () => {
    const ok = parseStreamLine('{"type":"result","subtype":"success","is_error":false,"result":"Fertig.","num_turns":3}');
    expect(ok.final).toEqual({ isError: false, subtype: "success", text: "Fertig.", numTurns: 3 });
    expect(ok.chunks).toEqual([{ kind: "status", text: "Lauf beendet." }]);
    const bad = parseStreamLine('{"type":"result","subtype":"error_max_turns","is_error":true,"result":""}');
    expect(bad.final?.isError).toBe(true);
    expect(bad.final?.subtype).toBe("error_max_turns");
    expect(bad.chunks[0]?.kind).toBe("error");
  });

  it("toleriert unbekannte Ereignisse und Nicht-JSON ohne zu werfen", () => {
    expect(parseStreamLine('{"type":"rate_limit_event","x":1}').chunks).toEqual([{ kind: "status", text: "Ereignis «rate_limit_event»" }]);
    expect(parseStreamLine("42").chunks).toEqual([{ kind: "status", text: "Unbekanntes Ereignis" }]);
    expect(parseStreamLine("Warnung: etwas").chunks).toEqual([{ kind: "text", text: "Warnung: etwas" }]);
    expect(parseStreamLine("   ")).toEqual({ chunks: [], final: undefined, usageLimit: false });
  });

  it("ignoriert Fehlerfelder mit unbekannter Form nicht still, sondern meldet sie", () => {
    const line = parseStreamLine('{"type":"assistant","message":{"content":[],"error":"authentication_failed"}}');
    expect(line.chunks).toEqual([{ kind: "error", text: "Fehler der CLI: authentication_failed" }]);
    expect(line.usageLimit).toBe(false);
  });
});

describe("Nutzungslimit (FR-RUN-09)", () => {
  it("erkennt die Meldung in Fehlerergebnissen und in Nicht-JSON-Zeilen", () => {
    const result = parseStreamLine('{"type":"result","subtype":"error","is_error":true,"result":"Claude AI usage limit reached|1767000000"}');
    expect(result.usageLimit).toBe(true);
    expect(result.chunks[0]).toEqual({ kind: "error", text: "Nutzungslimit erreicht: Claude AI usage limit reached|1767000000" });
    expect(parseStreamLine("Nutzungslimit erreicht").usageLimit).toBe(true);
  });

  it("löst nicht aus, wenn der Text der Assistenz nur vom Limit spricht", () => {
    const line = parseStreamLine('{"type":"assistant","message":{"content":[{"type":"text","text":"Das Nutzungslimit ist ein Thema."}]}}');
    expect(line.usageLimit).toBe(false);
    expect(isUsageLimitText("kein Limit hier")).toBe(false);
  });
});

describe("Hilfsfunktionen", () => {
  it("kürzt lange Werkzeug-Eingaben und lässt leere weg", () => {
    expect(summarizeToolInput(undefined)).toBe("");
    expect(summarizeToolInput({})).toBe("");
    expect(summarizeToolInput({ text: "x".repeat(400) }).endsWith(" …")).toBe(true);
  });

  it("zerlegt Textstücke in Zeilen und hebt den Rest bis zum Ende auf", () => {
    const splitter = new LineSplitter();
    expect(splitter.push("eins\nzwe")).toEqual(["eins"]);
    expect(splitter.push("i\r\ndrei")).toEqual(["zwei\r"]);
    expect(splitter.flush()).toEqual(["drei"]);
    expect(splitter.flush()).toEqual([]);
  });
});

describe("Nutzungslimit von Claude: rate_limit_event und Fehlerart", () => {
  const event = (info: string): string => `{"type":"rate_limit_event","rate_limit_info":${info},"uuid":"u","session_id":"s"}`;

  it("erkennt ein abgewiesenes Limit samt Zeitpunkt der Rücksetzung", () => {
    const line = parseStreamLine(event('{"status":"rejected","resetsAt":1767000000,"rateLimitType":"five_hour"}'));
    expect(line.usageLimit).toBe(true);
    expect(line.usageLimitResetsAt).toEqual(new Date(1767000000 * 1000));
    expect(line.chunks).toEqual([{ kind: "error", text: "Nutzungslimit erreicht (five_hour), Rücksetzung 2025-12-29T09:20:00.000Z" }]);
  });

  it("meldet ein abgewiesenes Limit auch ohne Zeitpunkt", () => {
    const line = parseStreamLine(event('{"status":"rejected"}'));
    expect(line.usageLimit).toBe(true);
    expect(line.usageLimitResetsAt).toBeUndefined();
  });

  it("erzeugt für erlaubte Ereignisse weder Limit noch Eintrag", () => {
    for (const status of ["allowed", "allowed_warning"]) {
      const line = parseStreamLine(event(`{"status":"${status}","resetsAt":1767000000}`));
      expect(line.usageLimit).toBe(false);
      expect(line.chunks).toEqual([]);
    }
  });

  it("zählt ein abgewiesenes Limit nicht, wenn Zusatznutzung es deckt", () => {
    const line = parseStreamLine(event('{"status":"rejected","overageStatus":"allowed"}'));
    expect(line.usageLimit).toBe(false);
    expect(line.chunks).toEqual([]);
  });

  it("wertet die Fehlerart auf Ereignisebene nur zusammen mit dem Text als Limit", () => {
    const limit = parseStreamLine(
      '{"type":"assistant","message":{"content":[{"type":"text","text":"You\u2019ve hit your limit · resets 3pm (UTC)"}]},"error":"rate_limit"}',
    );
    expect(limit.usageLimit).toBe(true);
    const transient = parseStreamLine('{"type":"assistant","message":{"content":[{"type":"text","text":"Bitte warten."}]},"error":"rate_limit"}');
    expect(transient.usageLimit).toBe(false);
    expect(transient.chunks).toContainEqual({ kind: "error", text: "Fehler der CLI: rate_limit" });
  });

  it("erkennt die neuen Textmuster", () => {
    expect(isUsageLimitText("You've hit your usage limit")).toBe(true);
    expect(isUsageLimitText("You’ve reached your weekly limit")).toBe(true);
    expect(isUsageLimitText("Alles gut")).toBe(false);
  });
});
