import { Global, Module } from "@nestjs/common";
import { PostgresPubSub } from "./postgres-pubsub.js";
import { PUBSUB } from "./pubsub.js";
import { UpgradeRouter } from "./upgrade-router.js";

/** Pub/sub bus (PostgreSQL LISTEN/NOTIFY) and upgrade router; global because almost all modules send events. */
@Global()
@Module({
  providers: [PostgresPubSub, { provide: PUBSUB, useExisting: PostgresPubSub }, UpgradeRouter],
  exports: [PUBSUB, UpgradeRouter],
})
export class RealtimeModule {}
