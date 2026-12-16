import { Global, Module } from "@nestjs/common";
import { HarnessController } from "./harness.controller.js";
import { HarnessService } from "./harness.service.js";

/** Plugin system of the harness. Global because jobs, Files, Board, runners and the agents' tools query it. */
@Global()
@Module({ controllers: [HarnessController], providers: [HarnessService], exports: [HarnessService] })
export class HarnessModule {}
