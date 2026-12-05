import { Controller, Get } from "@nestjs/common";
import { HealthCheck, HealthCheckService } from "@nestjs/terminus";
import { HealthResponse } from "@orca/protocol";
import { Public } from "../auth/public.decorator.js";
import { DatabaseHealthIndicator } from "./database.health.js";

@Public()
@Controller("health")
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly database: DatabaseHealthIndicator,
  ) {}

  /** 200 wenn die Datenbank antwortet, sonst 503 (Terminus wirft `ServiceUnavailableException`). */
  @Get()
  @HealthCheck()
  async check(): Promise<HealthResponse> {
    const result = await this.health.check([() => this.database.ping("database")]);
    return HealthResponse.parse(result);
  }
}
