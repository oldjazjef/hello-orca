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
  // Ein Standard-Throttler ohne eigene Grenzen; `@Throttle` am Login setzt das Limit. Kein globaler ThrottlerGuard.
  imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 1000 }])],
  controllers: [AuthController],
  providers: [
    AuthService,
    LoginAttempts,
    PasswordService,
    SessionService,
    SessionCookieService,
    UserHandleService,
    // Reihenfolge: erst Content-Type (CSRF), dann Authentifizierung.
    { provide: APP_GUARD, useClass: JsonOnlyGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [PasswordService, SessionService, SessionCookieService, UserHandleService],
})
export class AuthModule {}
