import { Module } from "@nestjs/common";
import { FilesModule } from "../files/files.module.js";
import { ProjectsController } from "./projects.controller.js";
import { ProjectsService } from "./projects.service.js";

@Module({ imports: [FilesModule], controllers: [ProjectsController], providers: [ProjectsService] })
export class ProjectsModule {}
