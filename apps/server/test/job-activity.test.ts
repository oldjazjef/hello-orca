import { describe, expect, it } from "vitest";
import { activityOf, MAX_ACTIVITY_LENGTH, toolActivity } from "../src/jobs/job-activity.js";

describe("Tätigkeit eines Jobs aus der Live-Ausgabe", () => {
  it("beschreibt die üblichen Werkzeuge kurz und auf Deutsch", () => {
    expect(toolActivity('Read {"file_path":"/work/web/src/app/login.ts"}')).toBe("Liest login.ts");
    expect(toolActivity('Edit {"file_path":"C:\\\\repo\\\\README.md","old_string":"a"}')).toBe("Bearbeitet README.md");
    expect(toolActivity('Grep {"pattern":"loginForm","path":"src"}')).toBe("Sucht «loginForm»");
    expect(toolActivity('Bash {"command":"pnpm test"}')).toBe("Führt aus: pnpm test");
    expect(toolActivity('Bash {"command":"pnpm test","description":"Führt die Tests aus"}')).toBe("Führt die Tests aus");
    expect(toolActivity("Glob")).toBe("Sieht sich die Dateien an");
    expect(toolActivity('mcp__orca__propose_plan {"summary":"x"}')).toBe("Schreibt den Plan");
    expect(toolActivity('mcp__orca__request_job {"target":"grafik"}')).toBe("Beauftragt @grafik");
    expect(toolActivity('mcp__browser__browser_navigate {"url":"http://localhost"}')).toBe("Prüft im Browser");
    expect(toolActivity("SomethingNew")).toBe("Nutzt SomethingNew");
  });

  it("liest Felder auch aus abgeschnittenem JSON", () => {
    expect(toolActivity('Read {"file_path":"/work/a/very/long/path/to/file.ts", "offset": 1 …')).toBe("Liest file.ts");
    expect(toolActivity('Bash {"command":"echo \\"hallo\\" && ls')).toBe('Führt aus: echo "hallo" && ls');
  });

  it("nimmt den letzten aussagekräftigen Chunk eines Blocks", () => {
    expect(activityOf([{ kind: "tool", text: 'Read {"file_path":"a.ts"}' }, { kind: "text", text: "Ich sehe…" }])).toBe("Denkt nach und formuliert");
    expect(activityOf([{ kind: "text", text: "x" }, { kind: "tool", text: 'Read {"file_path":"a.ts"}' }, { kind: "status", text: "Lauf beendet." }])).toBe("Liest a.ts");
    expect(activityOf([{ kind: "status", text: "Sitzung gestartet." }])).toBe("Liest sich ein");
    expect(activityOf([{ kind: "error", text: "kaputt" }])).toBeUndefined();
    const long = activityOf([{ kind: "tool", text: `Bash {"command":"${"x".repeat(300)}"}` }]);
    expect(long?.length).toBe(MAX_ACTIVITY_LENGTH);
    expect(long?.endsWith("…")).toBe(true);
  });
});
