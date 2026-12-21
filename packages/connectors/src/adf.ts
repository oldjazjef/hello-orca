import { z } from "zod";

// Atlassian Document Format (Jira descriptions and comments) → plain Markdown-ish text.

interface AdfNode {
  type?: string | undefined;
  text?: string | undefined;
  content?: AdfNode[] | undefined;
  attrs?: Record<string, unknown> | undefined;
  marks?: { type: string; attrs?: Record<string, unknown> | undefined }[] | undefined;
}

const AdfNodeSchema: z.ZodType<AdfNode> = z.lazy(() =>
  z.object({
    type: z.string().optional(),
    text: z.string().optional(),
    content: z.array(AdfNodeSchema).optional(),
    attrs: z.record(z.string(), z.unknown()).optional(),
    marks: z.array(z.object({ type: z.string(), attrs: z.record(z.string(), z.unknown()).optional() })).optional(),
  }),
);

/** Text of an ADF document (or a plain string, which Jira returns for older fields); anything else yields an empty string. */
export function adfToText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  const parsed = AdfNodeSchema.safeParse(value);
  return parsed.success ? render(parsed.data, 0).replace(/\n{3,}/g, "\n\n").trim() : "";
}

function children(node: AdfNode, depth: number): string {
  return (node.content ?? []).map((child) => render(child, depth)).join("");
}

function render(node: AdfNode, depth: number): string {
  switch (node.type) {
    case "text": {
      let text = node.text ?? "";
      for (const mark of node.marks ?? []) {
        if (mark.type === "code") {
          text = `\`${text}\``;
        } else if (mark.type === "strong") {
          text = `**${text}**`;
        } else if (mark.type === "em") {
          text = `_${text}_`;
        } else if (mark.type === "link") {
          const href = mark.attrs?.["href"];
          if (typeof href === "string") {
            text = `[${text}](${href})`;
          }
        }
      }
      return text;
    }
    case "hardBreak":
      return "\n";
    case "paragraph":
      return `${children(node, depth)}\n\n`;
    case "heading": {
      const level = node.attrs?.["level"];
      return `${"#".repeat(typeof level === "number" ? Math.min(6, Math.max(1, level)) : 2)} ${children(node, depth)}\n\n`;
    }
    case "bulletList":
    case "orderedList":
      return `${(node.content ?? []).map((item, index) => `${"  ".repeat(depth)}${node.type === "orderedList" ? `${String(index + 1)}.` : "-"} ${render(item, depth + 1).trim()}\n`).join("")}\n`;
    case "listItem":
      return (node.content ?? []).map((child) => render(child, depth)).join("").replace(/\n\n/g, "\n");
    case "codeBlock":
      return `\`\`\`\n${children(node, depth)}\n\`\`\`\n\n`;
    case "blockquote":
      return `${children(node, depth)
        .trim()
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}\n\n`;
    case "rule":
      return "---\n\n";
    case "mention":
      return typeof node.attrs?.["text"] === "string" ? node.attrs["text"] : "@someone";
    case "emoji":
      return typeof node.attrs?.["text"] === "string" ? node.attrs["text"] : "";
    case "inlineCard":
      return typeof node.attrs?.["url"] === "string" ? node.attrs["url"] : "";
    case "table":
      return `${(node.content ?? []).map((row) => `| ${(row.content ?? []).map((cell) => children(cell, depth).replace(/\s+/g, " ").trim()).join(" | ")} |`).join("\n")}\n\n`;
    default:
      return children(node, depth);
  }
}
