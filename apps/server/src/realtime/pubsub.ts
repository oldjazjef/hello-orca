import { PubSubEvent } from "@orca/protocol";

/** Empfänger eines Ereignisses; Fehler werden vom Bus abgefangen und protokolliert, damit ein Empfänger die anderen nicht stört. */
export type PubSubHandler = (event: PubSubEvent) => void | Promise<void>;

/**
 * Austauschbarer Pub/Sub-Bus zwischen Server-Replikas (FR-SRV-04b). Ereignisse tragen nur IDs; die Empfänger laden
 * die Daten aus der Datenbank. Jede Replika (auch die sendende) erhält jedes Ereignis genau einmal.
 */
export interface PubSub {
  publish(event: PubSubEvent): Promise<void>;
  /** Registriert einen Empfänger; die Rückgabe meldet ihn wieder ab. */
  subscribe(handler: PubSubHandler): () => void;
}

export const PUBSUB = Symbol("ORCA_PUBSUB");

/** Verteilt ein bereits geparstes Ereignis an die Empfänger; Fehler eines Empfängers gehen an `onError`. */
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

/** Bus im Arbeitsspeicher für Unit-Tests und Einzelprozess-Tests. Das Ereignis geht durch das Schema wie auf dem Draht. */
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
