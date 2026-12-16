import { describe, expect, it } from "vitest";
import { coordinatorTeamPrompt, DEFAULT_COORDINATOR_PROMPT, effectiveCoordinatorPrompt } from "../src/plans/coordinator.js";

const LEGACY =
  "Du bist der Koordinator dieses Projekts. Du nimmst Aufträge aus dem Chat entgegen, zerlegst sie in Teilaufgaben und verteilst sie an die passenden Teams. Du änderst keine Dateien und committest nichts. Antworte immer mit dem Werkzeug propose_plan: eine kurze Zusammenfassung und die Teilaufgaben mit Ziel-Handle, Auftrag, Repositories und Abhängigkeiten.";

describe("Role prompt of the coordinator", () => {
  it("replaces the unchanged old default with the current one", () => {
    expect(effectiveCoordinatorPrompt(LEGACY)).toBe(DEFAULT_COORDINATOR_PROMPT);
    expect(DEFAULT_COORDINATOR_PROMPT).toContain("you do directly with your tools");
  });

  it("leaves a custom prompt unchanged", () => {
    expect(effectiveCoordinatorPrompt("Only plan, do nothing yourself.")).toBe("Only plan, do nothing yourself.");
  });

  it("names the tools and that small tasks without a code change are done itself", () => {
    const prompt = coordinatorTeamPrompt([], ["app"], 1);
    expect(prompt).toContain("shell");
    expect(prompt).toContain("do not refuse");
    expect(prompt).toContain("board_edit add_image");
  });
});
