import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { JsonOnlyGuard } from "../common/json-only.guard.js";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import { LoginAttempts } from "./login-attempts.js";
import { PasswordService } from "./password.service.js";
import { SessionCookieService } from "./session-cookie.service.js";
import { SessionService } from "./session.service.js";
import { UserHandleService } from "./user-handles.js";

@Module({
  // A default throttler without its own limits; `@Throttle` on login sets the limit. No global ThrottlerGuard.
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }])],
  controllers: [AuthController],
  providers: [
    AuthService,
    LoginAttempts,
    PasswordService,
    SessionService,
    SessionCookieService,
    UserHandleService,
    // Order: content type first (CSRF), then authentication.
    { provide: APP_GUARD, useClass: JsonOnlyGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [PasswordService, SessionService, SessionCookieService, UserHandleService],
})
export class AuthModule {}
