import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { PUBSUB_CHANNEL, PUBSUB_MAX_PAYLOAD_BYTES, PubSubEvent } from "@orca/protocol";
import { SQL_CLIENT, type SqlClient } from "../db/database.module.js";
import { deliver, type PubSub, type PubSubHandler } from "./pubsub.js";

/**
 * Pub/sub over PostgreSQL `LISTEN`/`NOTIFY` (FR-SRV-04b). `NOTIFY` has at most 8000 bytes of payload, so
 * events contain only IDs. The listener is its own connection that postgres.js rebuilds itself after drops.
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
      throw new Error(`Pub/sub payload too large (${String(Buffer.byteLength(payload))} bytes, the NOTIFY limit is 8000).`);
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
      this.logger.warn("Invalid pub/sub message (no JSON) ignored.");
      return;
    }
    const event = PubSubEvent.safeParse(json);
    if (!event.success) {
      this.logger.warn("Unknown pub/sub event ignored.");
      return;
    }
    deliver(this.handlers, event.data, (error: unknown) => {
      this.logger.error(`Receiver failed: ${error instanceof Error ? error.message : String(error)}`);
    }).catch(() => undefined);
  }
}
