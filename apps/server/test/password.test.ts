import { describe, expect, it } from "vitest";
import { PasswordService } from "../src/auth/password.service.js";

describe("PasswordService", () => {
  const passwords = new PasswordService();

  it("hashes with Argon2id and salts every hash anew", async () => {
    const [a, b] = await Promise.all([passwords.hash("a-long-password"), passwords.hash("a-long-password")]);
    expect(a).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(a).not.toBe(b);
  });

  it("verifies correct passwords and rejects wrong ones", async () => {
    const hash = await passwords.hash("a-long-password");
    expect(await passwords.verify(hash, "a-long-password")).toBe(true);
    expect(await passwords.verify(hash, "a-long-password ")).toBe(false);
  });

  it("returns false on a broken hash instead of throwing", async () => {
    expect(await passwords.verify("not-a-hash", "whatever")).toBe(false);
  });
});
