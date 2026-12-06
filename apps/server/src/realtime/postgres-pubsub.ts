import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { PUBSUB_CHANNEL, PUBSUB_MAX_PAYLOAD_BYTES, PubSubEvent } from "@orca/protocol";
import { SQL_CLIENT, type SqlClient } from "../db/database.module.js";
import { deliver, type PubSub, type PubSubHandler } from "./pubsub.js";

/**
 * Pub/Sub über PostgreSQL `LISTEN`/`NOTIFY` (FR-SRV-04b). `NOTIFY` hat höchstens 8000 Bytes Nutzlast, darum
 * enthalten Ereignisse nur IDs. Der Listener ist eine eigene Verbindung, die postgres.js nach Abbrüchen selbst neu aufbaut.
 */
@Injectable()
export class PostgresPubSub implements PubSub, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("PubSub");
  private readonly handlers = new Set<PubSubHandler>();
  private listener: { unlisten: () => Promise<void> } | undefined;

  constructor(@Inject(SQL_CLIENT) private readonly sql: SqlClient) {}

  async onModuleInit(): Promise<void> {
    this.listener = await this.sql.listen(PUBSUB_CHANNEL, (payload) => {
      this.receive(payload);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.listener?.unlisten();
    this.listener = undefined;
  }

  async publish(event: PubSubEvent): Promise<void> {
    const payload = JSON.stringify(PubSubEvent.parse(event));
    if (Buffer.byteLength(payload) > PUBSUB_MAX_PAYLOAD_BYTES) {
      throw new Error(`Pub/Sub-Nutzlast zu gross (${String(Buffer.byteLength(payload))} Bytes, Grenze von NOTIFY ist 8000).`);
    }
    await this.sql.notify(PUBSUB_CHANNEL, payload);
  }

  subscribe(handler: PubSubHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  private receive(payload: string): void {
    let json: unknown;
    try {
      json = JSON.parse(payload);
    } catch {
      this.logger.warn("Ungültige Pub/Sub-Nachricht (kein JSON) ignoriert.");
      return;
    }
    const event = PubSubEvent.safeParse(json);
    if (!event.success) {
      this.logger.warn("Unbekanntes Pub/Sub-Ereignis ignoriert.");
      return;
    }
    deliver(this.handlers, event.data, (error: unknown) => {
      this.logger.error(`Empfänger fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
    }).catch(() => undefined);
  }
}
