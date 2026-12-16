import { Module } from "@nestjs/common";
import { ChatUploadsController, FilesController } from "./files.controller.js";
import { FilesService } from "./files.service.js";
import { HostFilesController } from "./host-files.controller.js";

/** Files of the projects: shared files of the runners and humans. `FilesService` is available to other modules. */
@Module({ controllers: [FilesController, ChatUploadsController, HostFilesController], providers: [FilesService], exports: [FilesService] })
export class FilesModule {}
