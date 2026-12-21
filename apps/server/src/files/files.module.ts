import { Module } from "@nestjs/common";
import { ChatUploadsController, FilesController } from "./files.controller.js";
import { FilesService } from "./files.service.js";
import { HostFilesController } from "./host-files.controller.js";
import { ReferenceChanges } from "./reference-changes.js";
import { ReferencesController } from "./references.controller.js";
import { ReferencesService } from "./references.service.js";

/** Files of the projects: shared files of the runners and humans, and the references kept in them. */
@Module({
  controllers: [FilesController, ChatUploadsController, HostFilesController, ReferencesController],
  providers: [FilesService, ReferencesService, ReferenceChanges],
  exports: [FilesService, ReferencesService, ReferenceChanges],
})
export class FilesModule {}
