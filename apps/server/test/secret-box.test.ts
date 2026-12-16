import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSecretKey, SecretBox } from "../src/harness/secret-box.js";

describe("SecretBox", () => {
  const box = new SecretBox(Buffer.alloc(32, 7));

  it("encrypts and decrypts, with a different result every time", () => {
    const a = box.encrypt("secret");
    expect(a).not.toContain("secret");
    expect(box.isEncrypted(a)).toBe(true);
    expect(box.decrypt(a)).toBe("secret");
    expect(box.encrypt("secret")).not.toBe(a);
    expect(box.encrypt(a)).toBe(a);
  });

  it("reads old plaintext values unchanged", () => {
    expect(box.decrypt("alt")).toBe("alt");
  });

  it("refuses modified or foreign-encrypted values", () => {
    const stored = box.encrypt("secret");
    expect(() => new SecretBox(Buffer.alloc(32, 8)).decrypt(stored)).toThrow();
    expect(() => box.decrypt(`${stored.slice(0, -2)}AA`)).toThrow();
  });

  it("creates the key once and reads it again afterwards", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-key-"));
    try {
      const first = loadSecretKey(dir, undefined);
      expect(first.length).toBe(32);
      expect(statSync(join(dir, "secret.key")).mode & 0o077).toBe(0);
      expect(loadSecretKey(dir, undefined).equals(first)).toBe(true);
      expect(() => loadSecretKey(dir, "too-short")).toThrow();
      expect(loadSecretKey(dir, Buffer.alloc(32, 1).toString("base64")).equals(Buffer.alloc(32, 1))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
