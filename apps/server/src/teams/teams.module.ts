import { Module } from "@nestjs/common";
import { ProjectTeamsService } from "./project-teams.service.js";
import { ProjectTeamsController, TemplatesController } from "./teams.controller.js";
import { TemplatesService } from "./templates.service.js";

@Module({ controllers: [TemplatesController, ProjectTeamsController], providers: [TemplatesService, ProjectTeamsService] })
export class TeamsModule {}
