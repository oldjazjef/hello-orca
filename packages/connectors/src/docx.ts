import { inflateRawSync } from "node:zlib";
import { decodeEntities } from "./html.js";

// Text of a Word document (.docx = ZIP with `word/document.xml`), without a dependency: paragraphs, headings, list items,
// tabs, line breaks and table cells. Everything else (images, footnotes, headers) is left out.

/** Largest unpacked `document.xml` (guards against ZIP bombs). */
const MAX_XML_BYTES = 20 * 1024 * 1024;

/** One file of a ZIP by name, found through the central directory; `undefined` if absent or unreadable. */
function zipEntry(zip: Buffer, name: string): Buffer | undefined {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > zip.length) {
    return undefined;
  }
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let index = 0; index < count && at + 46 <= zip.length; index += 1) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    if (zip.subarray(at + 46, at + 46 + nameLength).toString("utf8") === name) {
      if (local + 30 > zip.length) {
        return undefined;
      }
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (method === 0) {
        return data.length > MAX_XML_BYTES ? undefined : data;
      }
      return method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_XML_BYTES }) : undefined;
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return undefined;
}

const PARAGRAPH = /<w:p[ >][\s\S]*?<\/w:p>/g;
const RUN_PART = /<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:(tab|br)(?: [^>]*)?\/>/g;

/** The document as Markdown-like text, or `undefined` if the bytes are not a readable .docx. */
export function docxToText(file: Buffer): string | undefined {
  let xml: string;
  try {
    const entry = zipEntry(file, "word/document.xml");
    if (entry === undefined) {
      return undefined;
    }
    xml = entry.toString("utf8");
  } catch {
    return undefined;
  }
  const blocks: string[] = [];
  for (const [paragraph] of xml.matchAll(PARAGRAPH)) {
    const text = [...paragraph.matchAll(RUN_PART)]
      .map((part) => (part[1] !== undefined ? decodeEntities(part[1]) : part[2] === "tab" ? "\t" : "\n"))
      .join("")
      .trim();
    if (text === "") {
      continue;
    }
    const heading = /<w:pStyle w:val="(?:Heading|berschrift|Ueberschrift|Überschrift)(\d)"/.exec(paragraph)?.[1];
    const title = paragraph.includes('<w:pStyle w:val="Title"');
    const item = paragraph.includes("<w:numPr>");
    blocks.push(title ? `# ${text}` : heading !== undefined ? `${"#".repeat(Math.min(6, Number(heading)))} ${text}` : item ? `- ${text}` : text);
  }
  return blocks.join("\n\n");
}
