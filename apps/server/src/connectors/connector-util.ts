import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** SHA-256 (hex) of a text. */
export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** A new webhook token (shown once); only its hash is stored. */
export function newWebhookToken(): string {
  return `ow_${randomBytes(24).toString("base64url")}`;
}

/** Constant-time comparison of a presented token with the stored hash. */
export function webhookTokenMatches(storedHash: string | null, presented: string): boolean {
  if (storedHash === null) {
    return false;
  }
  const expected = Buffer.from(storedHash, "hex");
  const actual = Buffer.from(sha256(presented), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Hash that decides whether a stored document changed: title, text and the facts the extraction sees. */
export function documentHash(document: { readonly title: string; readonly content: string; readonly url: string | null; readonly mime: string; readonly metadata: unknown }): string {
  return sha256(JSON.stringify([document.title, document.url, document.mime, document.content, document.metadata]));
}

/** Reads a request body into text; `limit` bytes at most (413 beyond). */
export async function readBodyText(stream: AsyncIterable<unknown>, limit: number): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk instanceof Uint8Array ? Buffer.from(chunk) : undefined;
    if (buffer === undefined) {
      return undefined;
    }
    size += buffer.length;
    if (size > limit) {
      return undefined;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
