import { Resvg } from "@resvg/resvg-js";
import type { ReviewMark } from "@orca/protocol";
import { imageSize } from "image-size";

/** Longest edge of the marked copy; large enough to see details, small enough for an agent's context. */
const MARKED_MAX_PIXELS = 1600;

/**
 * A copy of a reviewed image with the human's marks drawn in as numbered red circles (PNG). Agents (Codex in
 * particular) read "mark 1 at 40% from the left" poorly; a picture of the marks is unambiguous. `undefined` if the
 * image cannot be read.
 */
export function renderMarkedImage(source: Buffer, mimeType: string, marks: readonly ReviewMark[]): Buffer | undefined {
  try {
    const size = imageSize(source);
    if (size.width === 0 || size.height === 0) {
      return undefined;
    }
    const scale = Math.min(1, MARKED_MAX_PIXELS / Math.max(size.width, size.height));
    const w = Math.max(1, Math.round(size.width * scale));
    const h = Math.max(1, Math.round(size.height * scale));
    const radius = Math.max(14, Math.round(Math.min(w, h) * 0.035));
    const stroke = Math.max(3, Math.round(radius / 5));
    const circles = marks
      .map((mark, index) => {
        const cx = Math.round(mark.x * w);
        const cy = Math.round(mark.y * h);
        const label = String(index + 1);
        // The number sits next to the circle so that it does not hide what is marked.
        const lx = cx + radius + 4;
        const ly = cy - radius + 4;
        const font = Math.round(radius * 1.1);
        return (
          `<circle cx="${String(cx)}" cy="${String(cy)}" r="${String(radius)}" fill="none" stroke="#ffffff" stroke-width="${String(stroke + 4)}"/>` +
          `<circle cx="${String(cx)}" cy="${String(cy)}" r="${String(radius)}" fill="none" stroke="#e11d48" stroke-width="${String(stroke)}"/>` +
          `<rect x="${String(lx)}" y="${String(ly - font)}" width="${String(Math.round(font * 0.75 * label.length + 10))}" height="${String(font + 8)}" rx="4" fill="#e11d48"/>` +
          `<text x="${String(lx + 5)}" y="${String(ly + 2)}" font-family="DejaVu Sans" font-weight="bold" font-size="${String(font)}" fill="#ffffff">${label}</text>`
        );
      })
      .join("");
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${String(w)}" height="${String(h)}">` +
      `<image href="data:${mimeType};base64,${source.toString("base64")}" width="${String(w)}" height="${String(h)}"/>${circles}</svg>`;
    return new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: "DejaVu Sans" } }).render().asPng();
  } catch {
    return undefined;
  }
}

/** Path of the marked copy in Files: `reviews/<job>/<n>-<name>-marks.png`. */
export function markedImagePath(jobNumber: number, imagePath: string, index: number): string {
  const name = imagePath.split("/").pop() ?? "image";
  const base = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  return `reviews/${String(jobNumber)}/${String(index + 1)}-${base}-marks.png`;
}
