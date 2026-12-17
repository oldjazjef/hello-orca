import { Resvg } from "@resvg/resvg-js";
import { imageSize } from "image-size";
import { describe, expect, it } from "vitest";
import { thumbnail } from "../src/files/thumbnail.js";

function bigPng(width: number, height: number): Buffer {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${String(width)}" height="${String(height)}"><rect width="100%" height="100%" fill="#336699"/><circle cx="50" cy="50" r="40" fill="#fc0"/></svg>`;
  return new Resvg(svg).render().asPng();
}

describe("Image previews", () => {
  it("scales a large image down to the requested width and keeps the aspect ratio", () => {
    const source = bigPng(2000, 1000);
    const preview = thumbnail(source, "image/png", "a".repeat(64), 400);
    if (preview === undefined) {
      throw new Error("no preview");
    }
    const size = imageSize(preview);
    expect(size.width).toBe(400);
    expect(size.height).toBe(200);
  });

  it("never enlarges a small image", () => {
    const preview = thumbnail(bigPng(100, 50), "image/png", "b".repeat(64), 400);
    if (preview === undefined) {
      throw new Error("no preview");
    }
    expect(imageSize(preview).width).toBe(100);
  });

  it("returns undefined for data that is not an image", () => {
    expect(thumbnail(Buffer.from("not an image"), "image/png", "c".repeat(64), 400)).toBeUndefined();
  });
});
