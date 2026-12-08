import { Module } from "@nestjs/common";
import { ChatUploadsController, FilesController } from "./files.controller.js";
import { FilesService } from "./files.service.js";
import { HostFilesController } from "./host-files.controller.js";

/** Ablage der Projekte: gemeinsame Dateien der Runner und Menschen. `FilesService` steht anderen Modulen zur Verfügung. */
@Module({ controllers: [FilesController, ChatUploadsController, HostFilesController], providers: [FilesService], exports: [FilesService] })
export class FilesModule {}
