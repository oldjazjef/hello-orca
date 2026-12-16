import { Global, Module } from "@nestjs/common";
import { ModelProvidersController } from "./model-providers.controller.js";
import { ModelProvidersService } from "./model-providers.service.js";

/** Model providers of the workspaces. Global because teams, coordinator settings, jobs and runners check or resolve them. */
@Global()
@Module({ controllers: [ModelProvidersController], providers: [ModelProvidersService], exports: [ModelProvidersService] })
export class ModelProvidersModule {}
