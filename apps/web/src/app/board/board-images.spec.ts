import { describe, expect, it } from "vitest";
import { BoardImageLoader, inArea, previewWidth, sizedUrl, visibleArea } from "./board-images";

describe("Board images", () => {
  it("picks the smallest preview that is sharp enough, the original beyond", () => {
    expect(previewWidth(100, 1)).toBe(256);
    expect(previewWidth(300, 2)).toBe(1024);
    expect(previewWidth(2000, 1)).toBeUndefined();
    expect(sizedUrl("/f/content", 512)).toBe("/f/content?w=512");
    expect(sizedUrl("/f/content", undefined)).toBe("/f/content");
  });

  it("knows which elements are in view", () => {
    const area = visibleArea({ x: 0, y: 0, zoom: 2 }, 800, 600, 0);
    expect(area).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    const image = { kind: "image", x: 350, y: 250, w: 100, h: 100, fileId: "f", path: "p" } as const;
    expect(inArea(image, area)).toBe(true);
    expect(inArea({ ...image, x: 1000 }, area)).toBe(false);
    expect(inArea({ ...image, x: 1000 }, visibleArea({ x: 0, y: 0, zoom: 2 }, 800, 600, 0.5))).toBe(false);
    expect(inArea({ ...image, x: 500 }, visibleArea({ x: 0, y: 0, zoom: 2 }, 800, 600, 0.5))).toBe(true);
  });

  it("loads a few at a time and skips images no longer wanted", async () => {
    const started: string[] = [];
    const finishers = new Map<string, () => void>();
    const loader = new BoardImageLoader((url) => {
      started.push(url);
      return new Promise<void>((resolve) => finishers.set(url, resolve));
    }, 2);
    loader.want(["a", "b", "c", "d"]);
    expect(started).toEqual(["a", "b"]);
    loader.want(["x", "a", "b"]);
    finishers.get("a")?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(loader.loaded("a")).toBe(true);
    expect(started).toEqual(["a", "b", "x"]);
  });
});
