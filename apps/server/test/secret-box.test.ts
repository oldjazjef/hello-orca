import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSecretKey, SecretBox } from "../src/harness/secret-box.js";

describe("SecretBox", () => {
  const box = new SecretBox(Buffer.alloc(32, 7));

  it("verschlüsselt und entschlüsselt, jedes Mal mit anderem Ergebnis", () => {
    const a = box.encrypt("geheim");
    expect(a).not.toContain("geheim");
    expect(box.isEncrypted(a)).toBe(true);
    expect(box.decrypt(a)).toBe("geheim");
    expect(box.encrypt("geheim")).not.toBe(a);
    expect(box.encrypt(a)).toBe(a);
  });

  it("liest alte Klartextwerte unverändert", () => {
    expect(box.decrypt("alt")).toBe("alt");
  });

  it("verweigert veränderte oder fremd verschlüsselte Werte", () => {
    const stored = box.encrypt("geheim");
    expect(() => new SecretBox(Buffer.alloc(32, 8)).decrypt(stored)).toThrow();
    expect(() => box.decrypt(`${stored.slice(0, -2)}AA`)).toThrow();
  });

  it("legt den Schlüssel einmal an und liest ihn danach wieder", () => {
    const dir = mkdtempSync(join(tmpdir(), "orca-key-"));
    try {
      const first = loadSecretKey(dir, undefined);
      expect(first.length).toBe(32);
      expect(statSync(join(dir, "secret.key")).mode & 0o077).toBe(0);
      expect(loadSecretKey(dir, undefined).equals(first)).toBe(true);
      expect(() => loadSecretKey(dir, "zu-kurz")).toThrow();
      expect(loadSecretKey(dir, Buffer.alloc(32, 1).toString("base64")).equals(Buffer.alloc(32, 1))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
