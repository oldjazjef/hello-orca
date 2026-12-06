import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JobOutputMessage } from "@orca/protocol";
import { byteLength, JobOutputBatcher, splitText } from "../src/output-batcher.js";
import { JOB_ID } from "./fakes-job.js";

describe("splitText", () => {
  it("zerteilt nach Bytes, ohne Zeichen zu trennen", () => {
    const pieces = splitText("ä".repeat(10), 5);
    expect(pieces.every((piece) => byteLength(piece) <= 5)).toBe(true);
    expect(pieces.join("")).toBe("ä".repeat(10));
    expect(splitText("", 5)).toEqual([]);
  });
});

describe("JobOutputBatcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("bündelt Ausgabe bis zum Intervall und zählt seq ohne Lücke", () => {
    const sent: JobOutputMessage[] = [];
    const batcher = new JobOutputBatcher({ jobId: JOB_ID, send: (message) => sent.push(message), intervalMs: 500, maxBytes: 16_384 });
    batcher.add("text", "eins");
    batcher.add("tool", "Read {}");
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([
      {
        type: "jobOutput",
        jobId: JOB_ID,
        seq: 1,
        chunks: [
          { kind: "text", text: "eins" },
          { kind: "tool", text: "Read {}" },
        ],
      },
    ]);
    batcher.add("error", "kaputt");
    batcher.flush();
    batcher.flush();
    expect(sent.map((message) => message.seq)).toEqual([1, 2]);
  });

  it("sendet sofort, sobald eine Nachricht die Obergrenze erreichen würde, und hält jede unter 16 KB", () => {
    const sent: JobOutputMessage[] = [];
    const batcher = new JobOutputBatcher({ jobId: JOB_ID, send: (message) => sent.push(message), intervalMs: 500, maxBytes: 16_384 });
    const big = "x".repeat(10_000);
    batcher.add("text", big);
    batcher.add("text", big);
    batcher.add("text", big);
    batcher.flush();
    expect(sent.map((message) => message.seq)).toEqual([1, 2, 3]);
    for (const message of sent) {
      const total = message.chunks.reduce((sum, chunk) => sum + byteLength(chunk.text), 0);
      expect(total).toBeLessThanOrEqual(16_384);
    }
    expect(sent.flatMap((message) => message.chunks.map((chunk) => chunk.text)).join("")).toBe(big.repeat(3));
  });

  it("zerlegt einen einzelnen überlangen Text in mehrere Nachrichten", () => {
    const sent: JobOutputMessage[] = [];
    const batcher = new JobOutputBatcher({ jobId: JOB_ID, send: (message) => sent.push(message), intervalMs: 500, maxBytes: 1024 });
    batcher.add("text", "y".repeat(5000));
    batcher.flush();
    expect(sent.length).toBeGreaterThan(4);
    expect(sent.every((message) => message.chunks.every((chunk) => byteLength(chunk.text) <= 1024))).toBe(true);
  });
});
