import { describe, expect, it } from "vitest";
import { allTasksSettled, type ReportedTask, reportBackInstruction, reportBackRootText, taskTitle } from "../src/jobs/report-back.js";

const task = (overrides: Partial<ReportedTask> = {}): ReportedTask => ({
  number: 12,
  agentHandle: "artist",
  status: "succeeded",
  title: "Image proposal 1",
  result: "Saved `brainstorm/title/1.png` and showed it.",
  error: null,
  recovering: false,
  ...overrides,
});

describe("Report back to the coordinator", () => {
  it("waits until every task has ended and no failure analysis runs", () => {
    expect(allTasksSettled([])).toBe(false);
    expect(allTasksSettled([task(), task({ number: 13, status: "running" })])).toBe(false);
    expect(allTasksSettled([task(), task({ number: 13, status: "failed", recovering: true })])).toBe(false);
    expect(allTasksSettled([task(), task({ number: 13, status: "failed" }), task({ number: 14, status: "cancelled" })])).toBe(true);
  });

  it("names the tasks and the continuation in the thread", () => {
    expect(reportBackRootText([task(), task({ number: 13 })], 15, "koordinator")).toBe("Results of #12, #13 are back; @koordinator continues as #15.");
  });

  it("gives the coordinator the results and tells it to carry the conversation on", () => {
    const text = reportBackInstruction({
      number: 11,
      instruction: "I need 5 image proposals for the title screen.",
      tasks: [task(), task({ number: 13, status: "failed", result: null, error: "No image tool." })],
      recentMessages: ["Eme: I need 5 image proposals for the title screen."],
    });
    expect(text).toContain("job #11 have ended");
    expect(text).toContain("#12 @artist: Image proposal 1 (succeeded)");
    expect(text).toContain("brainstorm/title/1.png");
    expect(text).toContain("Error: No image tool.");
    expect(text).toContain("mcp__orca__ask_human");
    expect(text).toContain("Propose no plan");
    expect(text).toContain("Eme: I need 5 image proposals");
  });

  it("takes the first line of a task as its title", () => {
    expect(taskTitle("\n## Image proposal 2\n\nDraw a fox.")).toBe("Image proposal 2");
  });
});
