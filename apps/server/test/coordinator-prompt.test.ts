import { describe, expect, it } from "vitest";
import { coordinatorTeamPrompt, DEFAULT_COORDINATOR_PROMPT, effectiveCoordinatorPrompt } from "../src/plans/coordinator.js";

const LEGACY =
  "Du bist der Koordinator dieses Projekts. Du nimmst Aufträge aus dem Chat entgegen, zerlegst sie in Teilaufgaben und verteilst sie an die passenden Teams. Du änderst keine Dateien und committest nichts. Antworte immer mit dem Werkzeug propose_plan: eine kurze Zusammenfassung und die Teilaufgaben mit Ziel-Handle, Auftrag, Repositories und Abhängigkeiten.";

describe("Rollenprompt des Koordinators", () => {
  it("ersetzt den unveränderten alten Standard durch den aktuellen", () => {
    expect(effectiveCoordinatorPrompt(LEGACY)).toBe(DEFAULT_COORDINATOR_PROMPT);
    expect(DEFAULT_COORDINATOR_PROMPT).toContain("erledigst du direkt");
  });

  it("lässt einen eigenen Prompt unverändert", () => {
    expect(effectiveCoordinatorPrompt("Plane nur, mach nichts selbst.")).toBe("Plane nur, mach nichts selbst.");
  });

  it("nennt die Werkzeuge und dass kleine Aufgaben ohne Codeänderung selbst erledigt werden", () => {
    const prompt = coordinatorTeamPrompt([], ["app"], 1);
    expect(prompt).toContain("Shell");
    expect(prompt).toContain("lehne nicht ab");
    expect(prompt).toContain("board_edit add_image");
  });
});
