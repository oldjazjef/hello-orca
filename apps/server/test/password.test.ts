import { describe, expect, it } from "vitest";
import { PasswordService } from "../src/auth/password.service.js";

describe("PasswordService", () => {
  const passwords = new PasswordService();

  it("hasht mit Argon2id und salzt jeden Hash neu", async () => {
    const [a, b] = await Promise.all([passwords.hash("ein-langes-passwort"), passwords.hash("ein-langes-passwort")]);
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(a).not.toBe(b);
  });

  it("verifiziert richtige und lehnt falsche Passwörter ab", async () => {
    const hash = await passwords.hash("ein-langes-passwort");
    expect(await passwords.verify(hash, "ein-langes-passwort")).toBe(true);
    expect(await passwords.verify(hash, "ein-langes-passwort ")).toBe(false);
  });

  it("gibt bei kaputtem Hash false zurück statt zu werfen", async () => {
    expect(await passwords.verify("kein-hash", "egal")).toBe(false);
  });
});
