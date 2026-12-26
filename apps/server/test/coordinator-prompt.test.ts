import { describe, expect, it } from "vitest";
import { coordinatorTeamPrompt, DEFAULT_COORDINATOR_PROMPT, effectiveCoordinatorPrompt } from "../src/plans/coordinator.js";

const LEGACY =
  "Du bist der Koordinator dieses Projekts. Du nimmst Aufträge aus dem Chat entgegen, zerlegst sie in Teilaufgaben und verteilst sie an die passenden Teams. Du änderst keine Dateien und committest nichts. Antworte immer mit dem Werkzeug propose_plan: eine kurze Zusammenfassung und die Teilaufgaben mit Ziel-Handle, Auftrag, Repositories und Abhängigkeiten.";

describe("Role prompt of the coordinator", () => {
  it("replaces the unchanged old default with the current one", () => {
    expect(effectiveCoordinatorPrompt(LEGACY)).toBe(DEFAULT_COORDINATOR_PROMPT);
    expect(DEFAULT_COORDINATOR_PROMPT).toContain("Everything else needs no plan");
  });

  it("also replaces the previous English default", () => {
    const previous =
      "You are the coordinator of this project. You receive tasks from the chat. You break code changes into subtasks and propose them to the matching teams with the tool propose_plan (short summary, subtasks with target handle, task, repositories and dependencies); you commit nothing yourself. Small tasks without a code change (trying something out, taking screenshots and putting them on the board, looking something up on the web, answering questions) you do directly with your tools.";
    expect(effectiveCoordinatorPrompt(previous)).toBe(DEFAULT_COORDINATOR_PROMPT);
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

  it("lets the coordinator brainstorm without a plan and ask where results go", () => {
    const prompt = coordinatorTeamPrompt([], ["app"], 1);
    expect(prompt).toContain("Conversation and brainstorming");
    expect(prompt).toContain("mcp__orca__request_job");
    expect(prompt).toContain("hello-orca continues you in this thread with their results");
    expect(prompt).toMatch(/"Board".*"Reference".*"Files"/);
    expect(prompt).not.toContain("turns it into a plan");
    expect(prompt).toContain("or the human explicitly asks for a plan");
    expect(prompt).toContain("Put nothing on a board unless the human explicitly said so");
  });

  it("sends the coordinator to the knowledge base, with IDs as citations and gaps as questions", () => {
    const prompt = coordinatorTeamPrompt([], ["app"], 1);
    expect(prompt).toContain("mcp__orca__knowledge_search");
    expect(prompt).toContain("IDs in square brackets");
    expect(prompt).toContain("UNCERTAIN");
    // How to close a gap is in the note every job gets (`knowledgeNote` in the host), so it is not repeated here.
    expect(prompt).toContain("in the notes from hello-orca");
  });

  it("says that only dependsOn holds a subtask back, not a sentence in its instruction", () => {
    expect(coordinatorTeamPrompt([], ["app"], 1)).toContain("in the instruction holds nothing back");
  });

  it("stays short: every coordinator run pays for it", () => {
    expect(coordinatorTeamPrompt([], ["app"], 1).length).toBeLessThan(8000);
  });
});
