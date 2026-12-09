import { Global, Module } from "@nestjs/common";
import { HarnessController } from "./harness.controller.js";
import { HarnessService } from "./harness.service.js";

/** Plugin-System des Harness. Global, weil Jobs, Ablage, Board, Runner und Werkzeuge der Agents es abfragen. */
@Global()
@Module({ controllers: [HarnessController], providers: [HarnessService], exports: [HarnessService] })
export class HarnessModule {}
