import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream, type ReadStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";

/** Result of a stored upload. */
export interface StoredBlob {
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/** The upload is larger than allowed. */
export class BlobTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`The file is too large (at most ${String(maxBytes)} bytes).`);
    this.name = "BlobTooLargeError";
  }
}

/** Counts bytes and computes the SHA-256; aborts as soon as `maxBytes` is exceeded. */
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
 * Bytes of Files on disk: `<root>/<projectId>/<storageKey>`. An upload goes into a temporary file first
 * and is only renamed after complete receipt; an aborted upload leaves nothing behind.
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

  /** Removes all bytes of a project (when the project is deleted). */
  async removeProject(projectId: string): Promise<void> {
    await rm(join(this.root, projectId), { recursive: true, force: true });
  }

  private pathOf(projectId: string, storageKey: string): string {
    return join(this.root, projectId, storageKey);
  }
}
