import { Global, Module } from "@nestjs/common";
import { PostgresPubSub } from "./postgres-pubsub.js";
import { PUBSUB } from "./pubsub.js";
import { UpgradeRouter } from "./upgrade-router.js";

/** Pub/Sub-Bus (PostgreSQL LISTEN/NOTIFY) und Upgrade-Verteiler; global, weil fast alle Module Ereignisse senden. */
@Global()
@Module({
  providers: [PostgresPubSub, { provide: PUBSUB, useExisting: PostgresPubSub }, UpgradeRouter],
  exports: [PUBSUB, UpgradeRouter],
})
export class RealtimeModule {}
