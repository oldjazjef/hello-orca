import type { DocumentLink } from "@orca/protocol";

// A small HTML → Markdown converter for what the connectors read (Confluence storage format, web pages). It tokenizes the
// markup, skips scripts, styles and chrome and keeps headings, paragraphs, lists, links, code, quotes and tables.
// It is not a full HTML parser; it is deterministic and never throws.

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", copy: "©", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, name: string) => {
    if (name.startsWith("#x") || name.startsWith("#X")) {
      return safeCodePoint(Number.parseInt(name.slice(2), 16), whole);
    }
    if (name.startsWith("#")) {
      return safeCodePoint(Number.parseInt(name.slice(1), 10), whole);
    }
    return ENTITIES[name] ?? whole;
  });
}

function safeCodePoint(code: number, fallback: string): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</g;
const ATTRIBUTE = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function attributes(raw: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const match of raw.matchAll(ATTRIBUTE)) {
    const name = match[1];
    if (name !== undefined) {
      result.set(name.toLowerCase(), decodeEntities(match[2] ?? match[3] ?? match[4] ?? ""));
    }
  }
  return result;
}

const SKIPPED = new Set(["script", "style", "noscript", "svg", "template", "iframe"]);
const CHROME = new Set(["nav", "footer", "aside", "form"]);
const BLOCKS = new Set(["p", "div", "section", "article", "main", "header", "tr", "ul", "ol", "table", "figure", "dl", "dd", "dt", "details", "summary", "ac:rich-text-body", "ac:task", "ac:structured-macro"]);
const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "area", "base", "col", "embed", "source", "track", "wbr"]);

export interface HtmlOptions {
  /** Resolves relative links; without it relative links stay as written. */
  readonly baseUrl?: string | undefined;
  /** Skip `nav`, `footer`, `aside` and `form` (web pages); Confluence keeps everything. */
  readonly dropChrome?: boolean;
}

export interface HtmlResult {
  readonly markdown: string;
  readonly links: DocumentLink[];
  /** Text of `<title>` or the first `<h1>`. */
  readonly title: string | undefined;
}

interface ListState {
  ordered: boolean;
  index: number;
}

/** Converts HTML to Markdown. */
export function htmlToMarkdown(html: string, options: HtmlOptions = {}): HtmlResult {
  const out: string[] = [];
  const links: DocumentLink[] = [];
  const seenLinks = new Set<string>();
  const lists: ListState[] = [];
  const hrefs: (string | undefined)[] = [];
  const skipStack: string[] = [];
  let pre = 0;
  let title: string | undefined;
  let titleBuffer: string | undefined;
  let h1Buffer: string | undefined;
  let firstH1: string | undefined;
  let rowCells = 0;
  let headerRow = false;
  let macroName: string | undefined;
  let blockquote = 0;

  const emit = (text: string): void => {
    out.push(text);
  };
  const blockBreak = (): void => {
    const last = out[out.length - 1];
    if (last === undefined) {
      return;
    }
    if (!last.endsWith("\n\n")) {
      out.push(last.endsWith("\n") ? "\n" : "\n\n");
    }
  };
  const lineBreak = (): void => {
    const last = out[out.length - 1];
    if (last !== undefined && !last.endsWith("\n")) {
      out.push("\n");
    }
  };
  const quotePrefix = (): string => (blockquote > 0 ? "> ".repeat(blockquote) : "");

  for (const token of html.matchAll(TOKEN)) {
    const whole = token[0];
    if (whole.startsWith("<!--")) {
      continue;
    }
    if (whole.startsWith("<![CDATA[")) {
      if (skipStack.length === 0) {
        emit(pre > 0 ? (token[1] ?? "") : (token[1] ?? "").replace(/\s+/g, " "));
      }
      continue;
    }
    const name = token[3]?.toLowerCase();
    if (name === undefined) {
      // Text.
      if (skipStack.length > 0) {
        continue;
      }
      const decoded = decodeEntities(whole);
      if (titleBuffer !== undefined) {
        titleBuffer += decoded;
        continue;
      }
      if (h1Buffer !== undefined) {
        h1Buffer += decoded;
      }
      if (pre > 0) {
        emit(decoded);
        continue;
      }
      const collapsed = decoded.replace(/\s+/g, " ");
      const last = out[out.length - 1];
      const atLineStart = last === undefined || last.endsWith("\n");
      emit(atLineStart ? `${quotePrefix()}${collapsed.replace(/^ /, "")}` : last.endsWith(" ") ? collapsed.replace(/^ /, "") : collapsed);
      continue;
    }
    const closing = token[2] === "/";
    const attrs = closing ? new Map<string, string>() : attributes(token[4] ?? "");
    const selfClosing = VOID.has(name) || (token[4] ?? "").trimEnd().endsWith("/");

    if (skipStack.length > 0) {
      const top = skipStack[skipStack.length - 1];
      if (closing && top === name) {
        skipStack.pop();
      } else if (!closing && top === name && !selfClosing) {
        skipStack.push(name);
      }
      continue;
    }
    if (!closing && !selfClosing && (SKIPPED.has(name) || (options.dropChrome === true && CHROME.has(name)) || name === "ac:parameter")) {
      skipStack.push(name);
      continue;
    }

    switch (name) {
      case "title":
        if (!closing) {
          titleBuffer = "";
        } else if (titleBuffer !== undefined) {
          title = titleBuffer.replace(/\s+/g, " ").trim();
          titleBuffer = undefined;
        }
        break;
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6": {
        if (!closing) {
          blockBreak();
          emit(`${quotePrefix()}${"#".repeat(Number(name.slice(1)))} `);
          h1Buffer = name === "h1" && firstH1 === undefined ? "" : undefined;
        } else {
          if (h1Buffer !== undefined) {
            firstH1 = h1Buffer.replace(/\s+/g, " ").trim();
            h1Buffer = undefined;
          }
          blockBreak();
        }
        break;
      }
      case "br":
        emit("\n");
        break;
      case "hr":
        blockBreak();
        emit("---\n\n");
        break;
      case "ul":
      case "ol":
        if (!closing) {
          if (lists.length === 0) {
            blockBreak();
          }
          lists.push({ ordered: name === "ol", index: 0 });
        } else {
          lists.pop();
          if (lists.length === 0) {
            blockBreak();
          } else {
            lineBreak();
          }
        }
        break;
      case "li":
        if (!closing) {
          lineBreak();
          const list = lists[lists.length - 1];
          if (list !== undefined) {
            list.index += 1;
          }
          emit(`${quotePrefix()}${"  ".repeat(Math.max(0, lists.length - 1))}${list?.ordered === true ? `${String(list.index)}. ` : "- "}`);
        } else {
          lineBreak();
        }
        break;
      case "a":
        if (!closing) {
          const href = attrs.get("href");
          hrefs.push(href);
          if (href !== undefined) {
            emit("[");
          }
        } else {
          const href = hrefs.pop();
          if (href !== undefined) {
            const absolute = resolveLink(href, options.baseUrl);
            emit(absolute === undefined ? "]" : `](${absolute})`);
            if (absolute !== undefined && /^https?:/.test(absolute) && !seenLinks.has(absolute) && links.length < 500) {
              seenLinks.add(absolute);
              links.push({ kind: "link", target: absolute, url: absolute });
            }
          }
        }
        break;
      case "strong":
      case "b":
        emit("**");
        break;
      case "em":
      case "i":
        emit("_");
        break;
      case "code":
        if (pre === 0) {
          emit("`");
        }
        break;
      case "pre":
        if (!closing) {
          blockBreak();
          emit("```\n");
          pre += 1;
        } else {
          pre = Math.max(0, pre - 1);
          lineBreak();
          emit("```\n\n");
        }
        break;
      case "blockquote":
        if (!closing) {
          blockBreak();
          blockquote += 1;
        } else {
          blockquote = Math.max(0, blockquote - 1);
          blockBreak();
        }
        break;
      case "img": {
        const alt = attrs.get("alt");
        if (alt !== undefined && alt !== "") {
          emit(`[image: ${alt}]`);
        }
        break;
      }
      case "table":
        blockBreak();
        break;
      case "tr":
        if (!closing) {
          rowCells = 0;
          headerRow = false;
          emit("| ");
        } else {
          emit("\n");
          if (headerRow) {
            emit(`|${" --- |".repeat(Math.max(1, rowCells))}\n`);
          }
        }
        break;
      case "th":
      case "td":
        if (!closing) {
          if (name === "th") {
            headerRow = true;
          }
          rowCells += 1;
        } else {
          emit(" | ");
        }
        break;
      case "ac:structured-macro":
        if (!closing) {
          macroName = attrs.get("ac:name");
          if (macroName === "code") {
            blockBreak();
            emit("```\n");
            pre += 1;
          }
        } else {
          if (macroName === "code") {
            pre = Math.max(0, pre - 1);
            lineBreak();
            emit("```\n\n");
          }
          macroName = undefined;
        }
        break;
      case "ri:page": {
        const target = attrs.get("ri:content-title");
        if (!closing && target !== undefined && links.length < 500) {
          links.push({ kind: "page", target });
        }
        break;
      }
      default:
        break;
    }
    if (BLOCKS.has(name) && name !== "ul" && name !== "ol" && name !== "tr" && name !== "table" && name !== "ac:structured-macro" && (closing || name === "p")) {
      blockBreak();
    }
  }
  const markdown = out
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { markdown, links, title: title !== undefined && title !== "" ? title : firstH1 };
}

function resolveLink(href: string, baseUrl: string | undefined): string | undefined {
  const trimmed = href.trim();
  if (trimmed === "" || /^(javascript|mailto|tel|data):/i.test(trimmed)) {
    return undefined;
  }
  if (baseUrl !== undefined && URL.canParse(trimmed, baseUrl)) {
    return new URL(trimmed, baseUrl).toString();
  }
  return trimmed;
}
