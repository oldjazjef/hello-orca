import { Injectable } from "@nestjs/common";
import { hash, verify } from "@node-rs/argon2";

/** Argon2id with the OWASP minimum values (19 MiB, 2 passes, 1 thread). */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

@Injectable()
export class PasswordService {
  private dummyHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  /** `false` for a wrong password and for an unreadable hash. */
  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /** Prevents the response time from revealing whether an email address exists: unknown accounts are hashed too. */
  async verifyAgainstDummy(password: string): Promise<void> {
    this.dummyHash ??= this.hash("orca-dummy-password");
    await this.verify(await this.dummyHash, password);
  }
}
