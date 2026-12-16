import { PubSubEvent } from "@orca/protocol";

/** Receiver of an event; errors are caught by the bus and logged so that one receiver does not disturb the others. */
export type PubSubHandler = (event: PubSubEvent) => void | Promise<void>;

/**
 * Exchangeable pub/sub bus between server replicas (FR-SRV-04b). Events carry only IDs; the receivers load
 * the data from the database. Every replica (including the sending one) receives each event exactly once.
 */
export interface PubSub {
  publish(event: PubSubEvent): Promise<void>;
  /** Registers a receiver; the return value unregisters it again. */
  subscribe(handler: PubSubHandler): () => void;
}

export const PUBSUB = Symbol("ORCA_PUBSUB");

/** Distributes an already parsed event to the receivers; errors of a receiver go to `onError`. */
export async function deliver(handlers: Iterable<PubSubHandler>, event: PubSubEvent, onError: (error: unknown) => void): Promise<void> {
  await Promise.all(
    [...handlers].map(async (handler) => {
      try {
        await handler(event);
      } catch (error) {
        onError(error);
      }
    }),
  );
}

/** In-memory bus for unit tests and single-process tests. The event goes through the schema as on the wire. */
export class InMemoryPubSub implements PubSub {
  private readonly handlers = new Set<PubSubHandler>();
  readonly errors: unknown[] = [];

  async publish(event: PubSubEvent): Promise<void> {
    const parsed = PubSubEvent.parse(JSON.parse(JSON.stringify(event)));
    await deliver(this.handlers, parsed, (error) => {
      this.errors.push(error);
    });
  }

  subscribe(handler: PubSubHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }
}
