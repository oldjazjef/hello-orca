import type { JobReportMessage } from "@orca/protocol";

/**
 * Puffert Job-Nachrichten, solange der Host nicht mit dem Server verbunden ist (FR-SRV-09). Beim nächsten `welcome`
 * gehen sie in der Reihenfolge ab, in der sie entstanden sind. Ist der Puffer voll, fällt die älteste Live-Ausgabe weg;
 * Status und Ergebnisse bleiben. Dadurch entstehen Lücken in `seq`, die der Server tolerieren muss.
 */
export class Outbox {
  private items: JobReportMessage[] = [];

  constructor(private readonly limit: number) {}

  get size(): number {
    return this.items.length;
  }

  /** Nimmt eine Nachricht auf und liefert die Zahl der dabei verworfenen Nachrichten. */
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

  /** Gibt alle gepufferten Nachrichten in Reihenfolge an `send` und leert den Puffer. */
  drain(send: (message: JobReportMessage) => void): number {
    const items = this.items;
    this.items = [];
    for (const item of items) {
      send(item);
    }
    return items.length;
  }
}
