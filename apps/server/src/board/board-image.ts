import { Resvg } from "@resvg/resvg-js";
import {
  BOARD_INK,
  BOARD_PIN_SIZE,
  BOARD_VIEW_MAX_PIXELS,
  type BoardElement,
  type BoardElementData,
  type BoardRegion,
  elementBounds,
  linePath,
  shapeRect,
  strokeOutlinePath,
  unionBounds,
} from "@orca/protocol";

/** Image data of a board image (`data:` URL) per file ID; if an entry is missing, the image draws a placeholder. */
export type ImageSources = ReadonlyMap<string, string>;

const MARGIN = 40;
const FONT = "Inter, DejaVu Sans, Arial, sans-serif";

function escapeXml(text: string): string {
  return text.replace(/[<>&"']/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[char] ?? char);
}

function num(value: number): string {
  return (Math.round(value * 100) / 100).toString();
}

/** Region for the image: the given one, the surroundings of elements or the whole board, with a margin. */
export function viewRegion(elements: readonly BoardElement[], region: BoardRegion | undefined, elementIds: readonly string[] | undefined): BoardRegion {
  if (region !== undefined) {
    return region;
  }
  const chosen = elementIds === undefined ? elements : elements.filter((element) => elementIds.includes(element.id));
  const bounds = unionBounds(chosen.map((element) => element.data));
  if (bounds === undefined) {
    return { x: 0, y: 0, w: 800, h: 600 };
  }
  return { x: bounds.x - MARGIN, y: bounds.y - MARGIN, w: Math.max(bounds.w + MARGIN * 2, 200), h: Math.max(bounds.h + MARGIN * 2, 150) };
}

/** Lines of a text with simple wrapping by estimated character width. */
function wrapLines(text: string, fontSize: number, width: number | null): string[] {
  const lines = text.split("\n");
  if (width === null) {
    return lines;
  }
  const perLine = Math.max(1, Math.floor(width / (fontSize * 0.56)));
  const result: string[] = [];
  for (const line of lines) {
    const words = line.split(" ");
    let current = "";
    for (const word of words) {
      const candidate = current === "" ? word : `${current} ${word}`;
      if (candidate.length > perLine && current !== "") {
        result.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    result.push(current);
  }
  return result;
}

function textBlock(lines: readonly string[], x: number, y: number, fontSize: number, color: string, halo = false): string {
  const lineHeight = fontSize * 1.3;
  const spans = lines.map((line, index) => `<tspan x="${num(x)}" y="${num(y + fontSize + index * lineHeight)}">${escapeXml(line === "" ? " " : line)}</tspan>`).join("");
  const outline = halo ? ' stroke="#fbfcfd" stroke-width="4" stroke-linejoin="round" paint-order="stroke"' : "";
  return `<text font-family="${FONT}" font-size="${num(fontSize)}" fill="${color}"${outline} xml:space="preserve">${spans}</text>`;
}

function elementSvg(data: BoardElementData, images: ImageSources, commentNumber: number): string {
  switch (data.kind) {
    case "stroke":
      return `<path d="${strokeOutlinePath(data)}" fill="${data.color}"/>`;
    case "shape": {
      if (data.shape === "line" || data.shape === "arrow") {
        return `<path d="${linePath(data)}" fill="none" stroke="${data.color}" stroke-width="${num(data.size)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
      const rect = shapeRect(data);
      const fill = data.fill ?? "none";
      return data.shape === "rect"
        ? `<rect x="${num(rect.x)}" y="${num(rect.y)}" width="${num(rect.w)}" height="${num(rect.h)}" rx="6" fill="${fill}" stroke="${data.color}" stroke-width="${num(data.size)}"/>`
        : `<ellipse cx="${num(rect.x + rect.w / 2)}" cy="${num(rect.y + rect.h / 2)}" rx="${num(rect.w / 2)}" ry="${num(rect.h / 2)}" fill="${fill}" stroke="${data.color}" stroke-width="${num(data.size)}"/>`;
    }
    case "text":
      return textBlock(wrapLines(data.text, data.fontSize, data.w), data.x, data.y, data.fontSize, data.color);
    case "note": {
      const inner = Math.max(10, data.w - 32);
      return (
        `<rect x="${num(data.x)}" y="${num(data.y)}" width="${num(data.w)}" height="${num(data.h)}" rx="4" fill="${data.color}" stroke="#00000014"/>` +
        textBlock(wrapLines(data.text, 18, inner), data.x + 16, data.y + 10, 18, BOARD_INK)
      );
    }
    case "image": {
      const source = images.get(data.fileId);
      if (source === undefined) {
        return `<rect x="${num(data.x)}" y="${num(data.y)}" width="${num(data.w)}" height="${num(data.h)}" fill="#e9ecef" stroke="#adb5bd" stroke-dasharray="6 4"/>${textBlock([data.path ?? "Image"], data.x + 8, data.y + 4, 14, "#495057")}`;
      }
      return `<image href="${source}" x="${num(data.x)}" y="${num(data.y)}" width="${num(data.w)}" height="${num(data.h)}" preserveAspectRatio="none"/>`;
    }
    case "knowledge": {
      const label = data.entryKind.toUpperCase();
      const title = data.title.length > 70 ? `${data.title.slice(0, 67)}…` : data.title;
      return (
        `<rect x="${num(data.x)}" y="${num(data.y)}" width="${num(data.w)}" height="${num(data.h)}" rx="8" fill="#f1f3f5" stroke="#1572a1" stroke-width="2"/>` +
        textBlock([label], data.x + 12, data.y + 8, 12, "#1572a1") +
        textBlock(wrapLines(title, 16, Math.max(10, data.w - 24)), data.x + 12, data.y + 28, 16, BOARD_INK)
      );
    }
    case "comment": {
      const color = data.resolved ? "#868e96" : "#1572a1";
      const y = data.y - BOARD_PIN_SIZE;
      return (
        `<rect x="${num(data.x)}" y="${num(y)}" width="${num(BOARD_PIN_SIZE)}" height="${num(BOARD_PIN_SIZE)}" rx="12" fill="${color}" stroke="#ffffff" stroke-width="2"/>` +
        `<text x="${num(data.x + BOARD_PIN_SIZE / 2)}" y="${num(y + 19)}" font-family="${FONT}" font-size="13" font-weight="700" fill="#ffffff" text-anchor="middle">K${String(commentNumber)}</text>` +
        textBlock([data.text.length > 60 ? `${data.text.slice(0, 57)}…` : data.text], data.x + BOARD_PIN_SIZE + 6, y + 2, 13, color, true)
      );
    }
  }
}

/** SVG of the board in the region (light background, comments as pins "K1", "K2" … with the start of the text). */
export function boardSvg(elements: readonly BoardElement[], region: BoardRegion, images: ImageSources): string {
  let comments = 0;
  const visible = elements.filter((element) => {
    const box = elementBounds(element.data);
    return box.x <= region.x + region.w && box.x + box.w >= region.x && box.y <= region.y + region.h && box.y + box.h >= region.y;
  });
  const body = visible
    .map((element) => {
      if (element.data.kind === "comment") {
        comments += 1;
      }
      return elementSvg(element.data, images, comments);
    })
    .join("\n");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(region.w)}" height="${num(region.h)}" viewBox="${num(region.x)} ${num(region.y)} ${num(region.w)} ${num(region.h)}">` +
    `<rect x="${num(region.x)}" y="${num(region.y)}" width="${num(region.w)}" height="${num(region.h)}" fill="#fbfcfd"/>\n${body}</svg>`
  );
}

/** Renders the SVG as PNG with at most `BOARD_VIEW_MAX_PIXELS` on the longer edge. */
export function renderPng(svg: string, region: BoardRegion): { png: Buffer; width: number; height: number } {
  const scale = Math.min(2, BOARD_VIEW_MAX_PIXELS / Math.max(region.w, region.h));
  const resvg = new Resvg(svg, {
    fitTo: { mode: "zoom", value: scale },
    font: { loadSystemFonts: true, defaultFontFamily: "DejaVu Sans" },
  });
  const rendered = resvg.render();
  return { png: rendered.asPng(), width: rendered.width, height: rendered.height };
}
