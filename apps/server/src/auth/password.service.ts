import { Injectable } from "@nestjs/common";
import { hash, verify } from "@node-rs/argon2";

/** Argon2id mit den OWASP-Mindestwerten (19 MiB, 2 Durchläufe, 1 Thread). */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

@Injectable()
export class PasswordService {
  private dummyHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  /** `false` bei falschem Passwort und bei unlesbarem Hash. */
  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /** Verhindert, dass die Antwortzeit verrät, ob eine E-Mail-Adresse existiert: auch für unbekannte Konten wird gehasht. */
  async verifyAgainstDummy(password: string): Promise<void> {
    this.dummyHash ??= this.hash("orca-dummy-password");
    await this.verify(await this.dummyHash, password);
  }
}
