import { docxToText } from "./docx.js";
import { htmlToMarkdown } from "./html.js";

// Which files of a drive the connectors turn into text. PDFs and other binary formats are skipped.

const TEXT_EXTENSIONS = new Set(["md", "markdown", "txt", "csv"]);
const HTML_EXTENSIONS = new Set(["html", "htm", "aspx"]);
/** Larger files are not downloaded. */
export const FILE_MAX_BYTES = 10 * 1024 * 1024;

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

export function isReadableFile(name: string): boolean {
  const extension = extensionOf(name);
  return extension === "docx" || TEXT_EXTENSIONS.has(extension) || HTML_EXTENSIONS.has(extension);
}

/** The text of a readable file, or `undefined` if it cannot be read. */
export function fileToText(name: string, bytes: Buffer, baseUrl?: string): string | undefined {
  const extension = extensionOf(name);
  if (extension === "docx") {
    return docxToText(bytes);
  }
  if (HTML_EXTENSIONS.has(extension)) {
    return htmlToMarkdown(bytes.toString("utf8"), { baseUrl }).markdown;
  }
  return TEXT_EXTENSIONS.has(extension) ? bytes.toString("utf8") : undefined;
}
