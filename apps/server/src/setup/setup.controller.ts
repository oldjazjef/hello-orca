import { Controller, Get, Post, Res } from "@nestjs/common";
import { SetupRequest, type SetupStatus, type UserProfile } from "@orca/protocol";
import type { Response } from "express";
import { Public } from "../auth/public.decorator.js";
import { SessionCookieService } from "../auth/session-cookie.service.js";
import { ZodBody } from "../common/zod-validation.pipe.js";
import { SetupService } from "./setup.service.js";

/** Öffentliche Endpunkte des Setup-Assistenten (FR-SRV-02); `POST` funktioniert nur, solange keine Einrichtung abgeschlossen ist. */
@Public()
@Controller("setup")
export class SetupController {
  constructor(
    private readonly setup: SetupService,
    private readonly cookies: SessionCookieService,
  ) {}

  @Get("status")
  status(): Promise<SetupStatus> {
    return this.setup.status();
  }

  @Post()
  async complete(@ZodBody(SetupRequest) body: SetupRequest, @Res({ passthrough: true }) response: Response): Promise<UserProfile> {
    const { user, session } = await this.setup.complete(body);
    this.cookies.set(response, session.token, session.expiresAt);
    return user;
  }
}
