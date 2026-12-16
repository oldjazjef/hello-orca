import { HttpException, HttpStatus, Injectable } from "@nestjs/common";

/** Failed attempts per email address within the window that lead to a lockout. */
export const MAX_FAILED_LOGINS = 10;
/** The window starts with the first failed attempt; after that the lockout applies until its end. */
export const FAILED_LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** Upper limit of remembered addresses, so attackers with made-up addresses cannot fill the memory. */
const MAX_TRACKED_ADDRESSES = 10_000;

interface Window {
  readonly startedAt: number;
  failures: number;
}

/**
 * Lockout per account against password guessing (in addition to the rate limit per IP): after
 * {@link MAX_FAILED_LOGINS} failed attempts for an email address, the server answers with 429 for the rest of the window,
 * even with the right password. The address is counted, not the account, so the response does not reveal whether it exists.
 * The counter lives in the process's memory, so it is not shared across multiple replicas and is lost on
 * restart (as with the rate limit per IP); for the single instance that is enough for now.
 */
@Injectable()
export class LoginAttempts {
  private readonly windows = new Map<string, Window>();

  /** Throws 429 if the address is locked out in the current window. */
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
      throw new HttpException("Too many failed sign-ins. Please try again later.", HttpStatus.TOO_MANY_REQUESTS);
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

  /** After a successful sign-in the count starts over. */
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
      // Everything is occupied and still valid: the oldest address yields (Map keeps insertion order).
      const oldest = this.windows.keys().next().value;
      if (oldest !== undefined) {
        this.windows.delete(oldest);
      }
    }
  }
}
