import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const PREFIX = "enc:v1:";
const KEY_FILE = "secret.key";

/** Liest den Schlüssel aus `ORCA_SECRET_KEY` (32 Byte, base64) oder legt ihn im Datenordner an (`secret.key`, nur für den Server lesbar). */
export function loadSecretKey(dataDir: string, fromEnv: string | undefined): Buffer {
  if (fromEnv !== undefined && fromEnv !== "") {
    const key = Buffer.from(fromEnv, "base64");
    if (key.length !== 32) {
      throw new Error("ORCA_SECRET_KEY muss 32 Byte in base64 sein (z. B. `openssl rand -base64 32`).");
    }
    return key;
  }
  const file = join(dataDir, KEY_FILE);
  if (existsSync(file)) {
    return Buffer.from(readFileSync(file, "utf8").trim(), "base64");
  }
  mkdirSync(dirname(file), { recursive: true });
  const key = randomBytes(32);
  writeFileSync(file, `${key.toString("base64")}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return key;
}

/** Verschlüsselt Geheimnisse (AES-256-GCM) für die Datenbank. Werte ohne Präfix gelten als alt und werden unverändert gelesen. */
export class SecretBox {
  constructor(private readonly key: Buffer) {}

  isEncrypted(value: string): boolean {
    return value.startsWith(PREFIX);
  }

  encrypt(plain: string): string {
    if (this.isEncrypted(plain)) {
      return plain;
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return `${PREFIX}${[iv, cipher.getAuthTag(), data].map((part) => part.toString("base64")).join(".")}`;
  }

  decrypt(stored: string): string {
    if (!this.isEncrypted(stored)) {
      return stored;
    }
    const [iv, tag, data] = stored.slice(PREFIX.length).split(".").map((part) => Buffer.from(part, "base64"));
    if (iv === undefined || tag === undefined || data === undefined) {
      throw new Error("Geheimnis beschädigt.");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }
}
