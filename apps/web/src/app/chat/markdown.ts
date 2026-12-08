// Markdown für Texte von Agents und Menschen im Chat, ohne HTML: Der Parser liefert Blöcke und Textstücke, die
// Komponente `RichText` rendert sie mit Angular-Templates. Text bleibt Text, Links nur mit http(s).

/** Ein Stück Text innerhalb einer Zeile. `href` ist nur bei Links gesetzt. */
export interface InlinePart {
  readonly text: string;
  readonly style: "plain" | "strong" | "em" | "code" | "link" | "mention";
  readonly href?: string;
}

export type InlineLine = readonly InlinePart[];

export type RichBlock =
  | { readonly kind: "paragraph"; readonly lines: readonly InlineLine[] }
  | { readonly kind: "heading"; readonly parts: InlineLine }
  | { readonly kind: "list"; readonly ordered: boolean; readonly start: number; readonly items: readonly InlineLine[] }
  | { readonly kind: "code"; readonly language: string; readonly text: string }
  | { readonly kind: "quote"; readonly lines: readonly InlineLine[] }
  | { readonly kind: "table"; readonly header: readonly InlineLine[]; readonly rows: readonly (readonly InlineLine[])[] }
  | { readonly kind: "rule" };

const BULLET = /^\s*[-*•+]\s+(.*)$/;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*)$/;
const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)/;
const QUOTE = /^\s*>\s?(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_DIVIDER = /^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*(:?-{3,}:?\s*)?\|?\s*$/;

function tableCells(line: string): InlineLine[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => inlineParts(cell.trim()));
}

/** Zerlegt einen Text in Blöcke. Unbekanntes bleibt als Absatz stehen. */
export function richBlocks(text: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let paragraph: InlineLine[] = [];
  let quote: InlineLine[] = [];
  let list: { ordered: boolean; start: number; items: InlineLine[] } | undefined;

  const flush = (): void => {
    if (paragraph.length > 0) {
      blocks.push({ kind: "paragraph", lines: paragraph });
      paragraph = [];
    }
    if (quote.length > 0) {
      blocks.push({ kind: "quote", lines: quote });
      quote = [];
    }
    if (list !== undefined) {
      blocks.push({ kind: "list", ordered: list.ordered, start: list.start, items: list.items });
      list = undefined;
    }
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const fence = FENCE.exec(line);
    if (fence !== null) {
      flush();
      const marker = fence[1] ?? "```";
      const code: string[] = [];
      index++;
      while (index < lines.length && !(lines[index] ?? "").trim().startsWith(marker)) {
        code.push(lines[index] ?? "");
        index++;
      }
      blocks.push({ kind: "code", language: (fence[2] ?? "").toLowerCase(), text: code.join("\n") });
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    if (TABLE_ROW.test(line) && TABLE_DIVIDER.test(lines[index + 1] ?? "")) {
      flush();
      const header = tableCells(line);
      const rows: InlineLine[][] = [];
      index += 2;
      while (index < lines.length && TABLE_ROW.test(lines[index] ?? "")) {
        rows.push(tableCells(lines[index] ?? ""));
        index++;
      }
      index--;
      blocks.push({ kind: "table", header, rows });
      continue;
    }
    if (RULE.test(line)) {
      flush();
      blocks.push({ kind: "rule" });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      flush();
      blocks.push({ kind: "heading", parts: inlineParts(heading[1] ?? "") });
      continue;
    }
    const quoted = QUOTE.exec(line);
    if (quoted !== null) {
      if (paragraph.length > 0 || list !== undefined) {
        flush();
      }
      quote.push(inlineParts(quoted[1] ?? ""));
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet === null ? NUMBERED.exec(line) : null;
    if (bullet !== null || numbered !== null) {
      const ordered = numbered !== null;
      if (paragraph.length > 0 || quote.length > 0 || (list !== undefined && list.ordered !== ordered)) {
        flush();
      }
      list ??= { ordered, start: numbered === null ? 1 : Number(numbered[1]), items: [] };
      list.items.push(inlineParts((numbered === null ? bullet?.[1] : numbered[2]) ?? ""));
      continue;
    }
    if (list !== undefined || quote.length > 0) {
      flush();
    }
    paragraph.push(inlineParts(line));
  }
  flush();
  return blocks;
}

const INLINE =
  /`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>]+[^\s<>.,;:!?)»"'])|\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?!\s)([^*]+?)\*(?![\w*])|(?<=^|[\s(])(@[a-zA-Z0-9-]+)/g;

/**
 * Zerlegt eine Zeile in Text, **fett**, *kursiv*, `Code`, Links ([Text](https://…) und nackte URLs) und @mentions.
 * Nicht geschlossene Marker bleiben Text.
 */
export function inlineParts(line: string): InlinePart[] {
  const parts: InlinePart[] = [];
  let last = 0;
  for (const match of line.matchAll(INLINE)) {
    if (match.index > last) {
      parts.push({ text: line.slice(last, match.index), style: "plain" });
    }
    const [, code, label, labelHref, url, strong, strongAlt, em, mention] = match;
    if (code !== undefined) {
      parts.push({ text: code, style: "code" });
    } else if (label !== undefined && labelHref !== undefined) {
      parts.push({ text: label, style: "link", href: labelHref });
    } else if (url !== undefined) {
      parts.push({ text: url, style: "link", href: url });
    } else if (strong !== undefined || strongAlt !== undefined) {
      parts.push({ text: strong ?? strongAlt ?? "", style: "strong" });
    } else if (em !== undefined) {
      parts.push({ text: em, style: "em" });
    } else {
      parts.push({ text: mention ?? "", style: "mention" });
    }
    last = match.index + match[0].length;
  }
  if (last < line.length) {
    parts.push({ text: line.slice(last), style: "plain" });
  }
  return parts;
}

/** Ein eingefärbtes Stück Code. */
export interface CodeToken {
  readonly text: string;
  readonly kind: "plain" | "comment" | "string" | "keyword" | "number" | "added" | "removed" | "meta";
}

const KEYWORDS = new Set(
  (
    "abstract as async await break case catch class const continue def default delete do elif else enum export extends false " +
    "finally fn for from function if implements import in interface is let match new None null pub readonly return self " +
    "static struct super switch this throw true try type typeof undefined use var void while with yield True False"
  ).split(" "),
);
const SHELL_KEYWORDS = new Set("if then else elif fi case esac for in do done while until function return export local set echo cd sudo".split(" "));
const SHELLS = new Set(["sh", "bash", "shell", "zsh", "console", "ps1", "powershell"]);

/** Sprachen mit `#`-Kommentaren. */
const HASH_COMMENTS = new Set(["sh", "bash", "shell", "zsh", "console", "py", "python", "yaml", "yml", "toml", "rb", "ruby", "dockerfile", "ps1", "powershell", "ini", "conf"]);

const CODE_TOKENS = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|\b(\d[\d_]*(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b/g;
const HASH_CODE_TOKENS = /(#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|\b(\d[\d_]*(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b/g;

/** Färbt Code einfach ein: Kommentare, Zeichenketten, Zahlen und Schlüsselwörter; Diffs zeilenweise. */
export function codeTokens(text: string, language: string): CodeToken[] {
  if (language === "diff" || language === "patch") {
    return text.split("\n").map((line, index, all) => {
      const suffix = index < all.length - 1 ? "\n" : "";
      const kind: CodeToken["kind"] = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : line.startsWith("@@") ? "meta" : "plain";
      return { text: line + suffix, kind };
    });
  }
  const pattern = HASH_COMMENTS.has(language) ? HASH_CODE_TOKENS : CODE_TOKENS;
  const keywords = SHELLS.has(language) ? SHELL_KEYWORDS : KEYWORDS;
  const tokens: CodeToken[] = [];
  let last = 0;
  const push = (value: string, kind: CodeToken["kind"]): void => {
    const previous = tokens.at(-1);
    if (previous?.kind === kind) {
      tokens[tokens.length - 1] = { text: previous.text + value, kind };
    } else if (value !== "") {
      tokens.push({ text: value, kind });
    }
  };
  for (const match of text.matchAll(new RegExp(pattern.source, "g"))) {
    if (match.index > last) {
      push(text.slice(last, match.index), "plain");
    }
    const [whole, comment, string, number, word] = match;
    if (comment !== undefined) {
      push(comment, "comment");
    } else if (string !== undefined) {
      push(string, "string");
    } else if (number !== undefined) {
      push(number, "number");
    } else {
      push(whole, word !== undefined && keywords.has(word) ? "keyword" : "plain");
    }
    last = match.index + whole.length;
  }
  if (last < text.length) {
    push(text.slice(last), "plain");
  }
  return tokens;
}

/** Geschätzte Zeilen eines Texts in einer Chat-Spalte; Grundlage für «Mehr anzeigen». */
export function estimatedLines(text: string, charsPerLine = 90): number {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
}

/**
 * Teilt einen Auftrag in Titel und Rest: Der Titel ist die erste Zeile, wenn sie kurz ist (so schreibt der Koordinator
 * seine Aufträge), sonst der erste Satz, gekürzt. `rest` ist der übrige Text, leer, wenn der Titel alles sagt.
 */
export function splitInstruction(instruction: string, maxTitle = 90): { readonly title: string; readonly rest: string } {
  const text = instruction.replace(/\r\n?/g, "\n").trim();
  const newline = text.indexOf("\n");
  const firstLine = (newline === -1 ? text : text.slice(0, newline))
    .replace(/^#+\s*/, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/:$/, "")
    .trim();
  if (firstLine.length <= maxTitle) {
    return { title: firstLine, rest: newline === -1 ? "" : text.slice(newline + 1).trim() };
  }
  const sentence = /^(.+?[.!?])(\s|$)/.exec(firstLine)?.[1] ?? firstLine;
  const title = sentence.length <= maxTitle ? sentence : `${sentence.slice(0, maxTitle - 1).trimEnd()}…`;
  return { title, rest: text };
}
