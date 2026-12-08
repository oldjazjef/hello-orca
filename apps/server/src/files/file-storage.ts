import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, type ReadStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Ergebnis eines gespeicherten Uploads. */
export interface StoredBlob {
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/** Der Upload ist grösser als erlaubt. */
export class BlobTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`Die Datei ist zu gross (höchstens ${String(maxBytes)} Byte).`);
    this.name = "BlobTooLargeError";
  }
}

/** Zählt Bytes und bildet den SHA-256; bricht ab, sobald `maxBytes` überschritten ist. */
class Measure extends Transform {
  readonly hash = createHash("sha256");
  size = 0;

  constructor(private readonly maxBytes: number) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.size += chunk.length;
    if (this.size > this.maxBytes) {
      callback(new BlobTooLargeError(this.maxBytes));
      return;
    }
    this.hash.update(chunk);
    callback(null, chunk);
  }
}

/**
 * Bytes der Ablage auf dem Datenträger: `<root>/<projectId>/<storageKey>`. Ein Upload geht zuerst in eine temporäre Datei
 * und wird erst nach vollständigem Empfang umbenannt; ein abgebrochener Upload hinterlässt nichts.
 */
export class FileStorage {
  constructor(private readonly root: string) {}

  async write(projectId: string, source: NodeJS.ReadableStream, maxBytes: number): Promise<StoredBlob> {
    const dir = join(this.root, projectId);
    await mkdir(dir, { recursive: true });
    const storageKey = randomUUID();
    const temp = join(dir, `${storageKey}.part`);
    const measure = new Measure(maxBytes);
    try {
      await pipeline(source, measure, createWriteStream(temp, { flags: "wx", mode: 0o600 }));
      await rename(temp, this.pathOf(projectId, storageKey));
    } catch (error: unknown) {
      await rm(temp, { force: true });
      throw error;
    }
    return { storageKey, sizeBytes: measure.size, sha256: measure.hash.digest("hex") };
  }

  read(projectId: string, storageKey: string): ReadStream {
    return createReadStream(this.pathOf(projectId, storageKey));
  }

  async remove(projectId: string, storageKey: string): Promise<void> {
    await rm(this.pathOf(projectId, storageKey), { force: true });
  }

  /** Entfernt alle Bytes eines Projekts (beim Löschen des Projekts). */
  async removeProject(projectId: string): Promise<void> {
    await rm(join(this.root, projectId), { recursive: true, force: true });
  }

  private pathOf(projectId: string, storageKey: string): string {
    return join(this.root, projectId, storageKey);
  }
}
