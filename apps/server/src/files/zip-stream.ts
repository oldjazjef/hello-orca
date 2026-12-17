import { crc32, createDeflateRaw } from "node:zlib";
import type { Readable } from "node:stream";

/** One file to put in the archive: its path inside the ZIP, its modification time and its bytes. */
export interface ZipSource {
  readonly path: string;
  readonly modifiedAt: Date;
  readonly open: () => Readable;
}

/** Largest archive this writer produces (no ZIP64: offsets and sizes are 32 bit). */
export const ZIP_MAX_BYTES = 0xffff_0000;
const ZIP_MAX_ENTRIES = 0xfffe;

interface CentralEntry {
  readonly name: Buffer;
  readonly dosTime: number;
  readonly dosDate: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly offset: number;
}

function dosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.min(Math.max(date.getUTCFullYear(), 1980), 2107);
  return {
    dosTime: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    dosDate: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

/**
 * Streams a ZIP archive (deflate, data descriptors, UTF-8 names) without holding a file in memory. Files are read one
 * after the other, so memory use stays small whatever the size of the selection. Throws if the archive would need ZIP64.
 */
export async function* zipStream(sources: readonly ZipSource[]): AsyncGenerator<Buffer> {
  if (sources.length > ZIP_MAX_ENTRIES) {
    throw new RangeError("Too many files for one archive.");
  }
  const central: CentralEntry[] = [];
  let offset = 0;
  const emit = (buffer: Buffer): Buffer => {
    offset += buffer.length;
    if (offset > ZIP_MAX_BYTES) {
      throw new RangeError("The archive is too large.");
    }
    return buffer;
  };
  for (const source of sources) {
    const name = Buffer.from(source.path, "utf8");
    const { dosTime, dosDate } = dosDateTime(source.modifiedAt);
    const start = offset;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0808, 6); // data descriptor + UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt16LE(name.length, 26);
    yield emit(Buffer.concat([local, name]));

    let crc = 0;
    let size = 0;
    let compressedSize = 0;
    const deflate = createDeflateRaw();
    const input = source.open();
    input.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      crc = crc32(buffer, crc);
      size += buffer.length;
    });
    input.on("error", (error) => {
      deflate.destroy(error);
    });
    input.pipe(deflate);
    const compressed: AsyncIterable<Buffer> = deflate;
    for await (const buffer of compressed) {
      compressedSize += buffer.length;
      yield emit(buffer);
    }

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(compressedSize, 8);
    descriptor.writeUInt32LE(size, 12);
    yield emit(descriptor);
    central.push({ name, dosTime, dosDate, crc, compressedSize, size, offset: start });
  }

  const centralStart = offset;
  for (const entry of central) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0808, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt16LE(entry.dosTime, 12);
    header.writeUInt16LE(entry.dosDate, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.compressedSize, 20);
    header.writeUInt32LE(entry.size, 24);
    header.writeUInt16LE(entry.name.length, 28);
    header.writeUInt32LE(entry.offset, 42);
    yield emit(Buffer.concat([header, entry.name]));
  }
  const centralSize = offset - centralStart;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralStart, 16);
  yield emit(end);
}
