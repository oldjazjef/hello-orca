import { HttpException, HttpStatus, Injectable } from "@nestjs/common";

/** Fehlversuche je E-Mail-Adresse, die innerhalb des Fensters zur Sperre führen. */
export const MAX_FAILED_LOGINS = 10;
/** Das Fenster beginnt mit dem ersten Fehlversuch; danach gilt die Sperre bis zu seinem Ende. */
export const FAILED_LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** Obergrenze der gemerkten Adressen, damit Angreifer mit erfundenen Adressen den Speicher nicht füllen können. */
const MAX_TRACKED_ADDRESSES = 10_000;

interface Window {
  readonly startedAt: number;
  failures: number;
}

/**
 * Sperre pro Konto gegen das Durchprobieren von Passwörtern (zusätzlich zum Rate-Limit pro IP): nach
 * {@link MAX_FAILED_LOGINS} Fehlversuchen für eine E-Mail-Adresse antwortet der Server für den Rest des Fensters mit 429,
 * auch bei richtigem Passwort. Gezählt wird die Adresse, nicht das Konto, damit die Antwort nicht verrät, ob es existiert.
 * Der Zähler liegt im Arbeitsspeicher des Prozesses und ist damit bei mehreren Replikas nicht gemeinsam und geht beim
 * Neustart verloren (wie beim Rate-Limit pro IP); für die Einzel-Instanz genügt das vorerst.
 */
@Injectable()
export class LoginAttempts {
  private readonly windows = new Map<string, Window>();

  /** Wirft 429, wenn die Adresse im aktuellen Fenster gesperrt ist. */
  assertAllowed(email: string, now = Date.now()): void {
    const window = this.windows.get(email);
    if (window === undefined) {
      return;
    }
    if (now - window.startedAt >= FAILED_LOGIN_WINDOW_MS) {
      this.windows.delete(email);
      return;
    }
    if (window.failures >= MAX_FAILED_LOGINS) {
      throw new HttpException("Zu viele fehlgeschlagene Anmeldungen. Bitte später erneut versuchen.", HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  recordFailure(email: string, now = Date.now()): void {
    const window = this.windows.get(email);
    if (window === undefined || now - window.startedAt >= FAILED_LOGIN_WINDOW_MS) {
      this.prune(now);
      this.windows.set(email, { startedAt: now, failures: 1 });
    } else {
      window.failures += 1;
    }
  }

  /** Nach erfolgreicher Anmeldung beginnt die Zählung neu. */
  reset(email: string): void {
    this.windows.delete(email);
  }

  private prune(now: number): void {
    if (this.windows.size < MAX_TRACKED_ADDRESSES) {
      return;
    }
    for (const [email, window] of this.windows) {
      if (now - window.startedAt >= FAILED_LOGIN_WINDOW_MS) {
        this.windows.delete(email);
      }
    }
    if (this.windows.size >= MAX_TRACKED_ADDRESSES) {
      // Alles belegt und noch gültig: die älteste Adresse weicht (Map behält die Einfügereihenfolge).
      const oldest = this.windows.keys().next().value;
      if (oldest !== undefined) {
        this.windows.delete(oldest);
      }
    }
  }
}
