import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { de } from "../src/i18n/de.js";
import { en } from "../src/i18n/en.js";
import { flatMessages, interpolate, resolveLanguage, setLanguage, t } from "../src/i18n/index.js";

describe("i18n", () => {
  const enMessages = flatMessages("en");
  const deMessages = flatMessages("de");

  it("has identical key sets in en and de", () => {
    expect(Object.keys(deMessages).sort()).toEqual(Object.keys(enMessages).sort());
    expect(Object.keys(enMessages).length).toBeGreaterThan(0);
  });

  it("has no empty strings", () => {
    for (const messages of [enMessages, deMessages]) {
      for (const [key, text] of Object.entries(messages)) {
        expect(text.trim(), key).not.toBe("");
      }
    }
  });

  it("uses the same placeholders in en and de", () => {
    const placeholders = (text: string): string[] => (text.match(/\{\w+\}/g) ?? []).sort();
    for (const [key, text] of Object.entries(enMessages)) {
      expect(placeholders(deMessages[key] ?? ""), key).toEqual(placeholders(text));
    }
  });

  it("exposes the source objects", () => {
    expect(en.menu.quit).toBe("Quit");
    expect(de.menu.quit).toBe("Beenden");
  });

  it("picks German for de locales and English otherwise", () => {
    expect(resolveLanguage("de")).toBe("de");
    expect(resolveLanguage("de-CH")).toBe("de");
    expect(resolveLanguage("en-US")).toBe("en");
    expect(resolveLanguage("fr")).toBe("en");
  });

  it("translates and interpolates in the active language", () => {
    try {
      setLanguage("en");
      expect(t("serverCheck.http", { status: 500 })).toBe("Server not reachable: HTTP 500.");
      setLanguage("de");
      expect(t("serverCheck.http", { status: 500 })).toBe("Server nicht erreichbar: HTTP 500.");
    } finally {
      setLanguage("en");
    }
  });

  it("keeps unknown placeholders", () => {
    expect(interpolate("a {x} b {y}", { x: 1 })).toBe("a 1 b {y}");
  });

  it("defines every key used by data-i18n attributes in the renderer pages", () => {
    const dir = join(__dirname, "..", "src", "renderer");
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".html"))) {
      const html = readFileSync(join(dir, file), "utf8");
      for (const match of html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) {
        expect(enMessages[match[1] ?? ""], `${file}: ${match[1] ?? ""}`).toBeDefined();
      }
    }
  });
});
