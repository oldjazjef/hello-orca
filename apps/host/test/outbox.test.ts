import { describe, expect, it } from "vitest";
import type { JobReportMessage } from "@orca/protocol";
import { Outbox } from "../src/outbox.js";
import { JOB_ID } from "./fakes-job.js";

const output = (seq: number): JobReportMessage => ({ type: "jobOutput", jobId: JOB_ID, seq, chunks: [{ kind: "text", text: "x" }] });
const status: JobReportMessage = { type: "jobStatus", jobId: JOB_ID, status: "running" };

describe("Outbox", () => {
  it("gibt die gepufferten Nachrichten in der Reihenfolge ab und leert sich", () => {
    const outbox = new Outbox(10);
    outbox.enqueue(status);
    outbox.enqueue(output(1));
    const sent: JobReportMessage[] = [];
    expect(outbox.drain((message) => sent.push(message))).toBe(2);
    expect(sent).toEqual([status, output(1)]);
    expect(outbox.size).toBe(0);
  });

  it("verwirft bei voller Kapazität zuerst Live-Ausgabe, nicht Status", () => {
    const outbox = new Outbox(3);
    outbox.enqueue(status);
    outbox.enqueue(output(1));
    outbox.enqueue(output(2));
    expect(outbox.enqueue(output(3))).toBe(1);
    const sent: JobReportMessage[] = [];
    outbox.drain((message) => sent.push(message));
    expect(sent).toEqual([status, output(2), output(3)]);
  });
});
