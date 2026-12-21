import { describe, expect, it } from "vitest";
import { ambiguousAnswerText, pickQuestion } from "../src/agent-tools/agent-tools.service.js";
import { humanWaitMs } from "../src/jobs/jobs.service.js";
import { renderMarkedImage, markedImagePath } from "../src/agent-tools/review-marks.js";
import { Resvg } from "@resvg/resvg-js";

// Newest first, as the server reads them: three image reviews of one work, each in its own step.
const rows = [
  { id: "c", job: { number: 14, threadRootMessageId: "step-14" } },
  { id: "b", job: { number: 13, threadRootMessageId: "step-13" } },
  { id: "a", job: { number: 12, threadRootMessageId: "step-12" } },
];

describe("Which waiting job a free reply in the thread answers", () => {
  it("prefers the step the human replied in", () => {
    expect(pickQuestion(rows, "step-13", "Image 1 rejected")?.id).toBe("b");
  });

  it("takes the job whose number the text names", () => {
    expect(pickQuestion(rows, "work", "#12 the desk is too small")?.id).toBe("a");
    expect(pickQuestion(rows, "work", "For #14: good")?.id).toBe("c");
  });

  it("does not guess between several jobs (no number, or several numbers)", () => {
    expect(pickQuestion(rows, "work", "Image 1 rejected")).toBeUndefined();
    expect(pickQuestion(rows, "work", "#12 and #13 are good")).toBeUndefined();
    expect(pickQuestion(rows, "work", "colour #ff0000 please")).toBeUndefined();
  });

  it("answers the only waiting job without a number", () => {
    expect(pickQuestion(rows.slice(0, 1), "work", "looks good")?.id).toBe("c");
    expect(pickQuestion<(typeof rows)[number]>([], "work", "looks good")).toBeUndefined();
  });

  it("names the waiting jobs in the note", () => {
    const text = ambiguousAnswerText([
      { number: 14, agentName: "Codex", review: true },
      { number: 12, agentName: "Claude", review: false },
    ]);
    expect(text).toContain("#14 (Codex, review), #12 (Claude, question)");
    expect(text).toContain('"#14 looks good"');
  });
});

describe("Time spent waiting for humans", () => {
  it("adds up answered, closed and still open questions", () => {
    const at = (minutes: number): Date => new Date(Date.UTC(2026, 11, 21, 12, minutes));
    const now = at(50);
    expect(
      humanWaitMs(
        [
          { createdAt: at(0), answeredAt: at(10), closedAt: null },
          { createdAt: at(20), answeredAt: null, closedAt: at(25) },
          { createdAt: at(40), answeredAt: null, closedAt: null },
        ],
        now,
      ),
    ).toBe(25 * 60_000);
  });
});

describe("Marked copy of a reviewed image", () => {
  it("draws the marks into a PNG of the image and names it after the job and image", () => {
    const source = new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#3366ff"/></svg>').render().asPng();
    const png = renderMarkedImage(source, "image/png", [{ x: 0.5, y: 0.5 }]);
    expect(png?.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect(png?.readUInt32BE(16)).toBe(200);
    expect(renderMarkedImage(Buffer.from("not an image"), "image/png", [{ x: 0.5, y: 0.5 }])).toBeUndefined();
    expect(markedImagePath(48, "comics/etx/panel-3.png", 1)).toBe("reviews/48/2-panel-3-marks.png");
  });
});
