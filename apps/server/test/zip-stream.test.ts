import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { zipStream } from "../src/files/zip-stream.js";
import { readZip } from "./zip-helper.js";

async function collect(chunks: AsyncIterable<Buffer>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of chunks) {
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

describe("zipStream", () => {
  it("writes a readable archive with folders, empty files and umlauts", async () => {
    const big = Buffer.alloc(300_000, "abc");
    const sources = [
      { path: "a/leer.txt", content: Buffer.alloc(0) },
      { path: "a/b/gross.bin", content: big },
      { path: "größe/ü.txt", content: Buffer.from("Grüße") },
    ];
    const archive = await collect(
      zipStream(sources.map((source) => ({ path: source.path, modifiedAt: new Date("2026-12-17T10:00:00Z"), open: () => Readable.from([source.content]) }))),
    );
    const files = readZip(archive);
    expect([...files.keys()]).toEqual(sources.map((source) => source.path));
    for (const source of sources) {
      expect(files.get(source.path)?.equals(source.content)).toBe(true);
    }
  });

  it("writes a valid empty archive", async () => {
    expect(readZip(await collect(zipStream([]))).size).toBe(0);
  });
});
