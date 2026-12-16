import type { JobReportMessage } from "@orca/protocol";

/**
 * Buffers job messages as long as the host is not connected to the server (FR-SRV-09). On the next `welcome`
 * they go out in the order in which they arose. If the buffer is full, the oldest live output drops out;
 * status and results stay. This creates gaps in `seq` that the server must tolerate.
 */
export class Outbox {
  private items: JobReportMessage[] = [];

  constructor(private readonly limit: number) {}

  get size(): number {
    return this.items.length;
  }

  /** Takes in a message and returns the number of messages discarded in the process. */
  enqueue(message: JobReportMessage): number {
    this.items.push(message);
    let dropped = 0;
    while (this.items.length > this.limit) {
      const index = this.items.findIndex((item) => item.type === "jobOutput");
      this.items.splice(index === -1 ? 0 : index, 1);
      dropped += 1;
    }
    return dropped;
  }

  /** Gives all buffered messages to `send` in order and empties the buffer. */
  drain(send: (message: JobReportMessage) => void): number {
    const items = this.items;
    this.items = [];
    for (const item of items) {
      send(item);
    }
    return items.length;
  }
}
