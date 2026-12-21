import { describe, expect, it } from "vitest";
import { adfToText } from "../src/adf.js";
import { decodeEntities, htmlToMarkdown } from "../src/html.js";

describe("htmlToMarkdown", () => {
  it("converts headings, paragraphs, lists, links and emphasis", () => {
    const result = htmlToMarkdown('<h1>Title</h1><p>Hello <strong>bold</strong> and <em>soft</em> <a href="/docs">docs</a>.</p><ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul><ol><li>first</li><li>second</li></ol>', { baseUrl: "https://example.com/a/" });
    expect(result.markdown).toBe("# Title\n\nHello **bold** and _soft_ [docs](https://example.com/docs).\n\n- one\n- two\n  - nested\n\n1. first\n2. second");
    expect(result.links).toEqual([{ kind: "link", target: "https://example.com/docs", url: "https://example.com/docs" }]);
    expect(result.title).toBe("Title");
  });

  it("skips scripts, styles and (for web pages) navigation, keeps the title", () => {
    const result = htmlToMarkdown("<html><head><title>My page</title><style>p{}</style></head><body><nav><a href='/x'>menu</a></nav><script>alert(1)</script><p>Text</p><footer>bye</footer></body></html>", { dropChrome: true });
    expect(result.markdown).toBe("Text");
    expect(result.title).toBe("My page");
  });

  it("keeps code blocks verbatim and renders tables", () => {
    const result = htmlToMarkdown("<pre><code>a  b\n  c</code></pre><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>");
    expect(result.markdown).toContain("```\na  b\n  c\n```");
    expect(result.markdown).toContain("| A | B |");
    expect(result.markdown).toContain("| --- | --- |");
    expect(result.markdown).toContain("| 1 | 2 |");
  });

  it("handles Confluence storage format: code macro, page links, no macro parameters", () => {
    const result = htmlToMarkdown(
      '<p>See <ac:link><ri:page ri:content-title="Other page" /></ac:link></p><ac:structured-macro ac:name="code"><ac:parameter ac:name="language">js</ac:parameter><ac:plain-text-body><![CDATA[const a = 1;\nconst b = 2;]]></ac:plain-text-body></ac:structured-macro>',
    );
    expect(result.markdown).toContain("```\nconst a = 1;\nconst b = 2;\n```");
    expect(result.markdown).not.toContain("js");
    expect(result.links).toEqual([{ kind: "page", target: "Other page" }]);
  });

  it("decodes entities and never throws on broken markup", () => {
    expect(decodeEntities("Fish &amp; Chips &#169; &#x1F600; &unknown;")).toBe("Fish & Chips © 😀 &unknown;");
    expect(() => htmlToMarkdown("<div><p>unclosed <b>bold <a href='x'>link")).not.toThrow();
  });

  it("ignores javascript: and mailto: links", () => {
    expect(htmlToMarkdown('<a href="javascript:alert(1)">x</a> <a href="mailto:a@b.c">m</a>').links).toEqual([]);
  });
});

describe("adfToText", () => {
  it("renders paragraphs, marks, lists and code", () => {
    const text = adfToText({
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Goal" }] },
        { type: "paragraph", content: [{ type: "text", text: "Ship it " }, { type: "text", text: "now", marks: [{ type: "strong" }] }, { type: "text", text: " (see " }, { type: "text", text: "spec", marks: [{ type: "link", attrs: { href: "https://x.test/spec" } }] }, { type: "text", text: ")" }] },
        { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }] }, { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "b" }] }] }] },
        { type: "codeBlock", content: [{ type: "text", text: "x = 1" }] },
      ],
    });
    expect(text).toBe("## Goal\n\nShip it **now** (see [spec](https://x.test/spec))\n\n- a\n- b\n\n```\nx = 1\n```");
  });

  it("accepts plain strings and ignores junk", () => {
    expect(adfToText("plain")).toBe("plain");
    expect(adfToText(null)).toBe("");
    expect(adfToText({ nope: 1 })).toBe("");
  });
});
