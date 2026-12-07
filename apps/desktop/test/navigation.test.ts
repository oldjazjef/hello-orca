import { describe, expect, it } from "vitest";
import { isAppUrl, isExternalHttpUrl, isLocalRendererUrl } from "../src/navigation.js";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

describe("isAppUrl", () => {
  const origin = "https://orca.example.ch";

  it("erlaubt Seiten auf derselben Origin", () => {
    expect(isAppUrl("https://orca.example.ch/workspaces/1", origin)).toBe(true);
    expect(isAppUrl("https://orca.example.ch/", origin)).toBe(true);
  });

  it("verbietet andere Hosts, Ports und Schemata", () => {
    expect(isAppUrl("https://evil.example.ch/", origin)).toBe(false);
    expect(isAppUrl("https://orca.example.ch.evil.test/", origin)).toBe(false);
    expect(isAppUrl("https://orca.example.ch:8443/", origin)).toBe(false);
    expect(isAppUrl("http://orca.example.ch/", origin)).toBe(false);
  });

  it("verbietet file-URLs und ungültige Eingaben", () => {
    expect(isAppUrl("file:///etc/passwd", origin)).toBe(false);
    expect(isAppUrl("keine url", origin)).toBe(false);
    expect(isAppUrl("https://orca.example.ch/", "")).toBe(false);
  });
});

describe("isExternalHttpUrl", () => {
  it("erkennt http und https", () => {
    expect(isExternalHttpUrl("https://example.org/doku")).toBe(true);
    expect(isExternalHttpUrl("http://example.org")).toBe(true);
  });

  it("lehnt andere Schemata und ungültige Eingaben ab", () => {
    expect(isExternalHttpUrl("file:///C:/Windows/system.ini")).toBe(false);
    expect(isExternalHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isExternalHttpUrl("mailto:a@b.ch")).toBe(false);
    expect(isExternalHttpUrl("kein link")).toBe(false);
  });
});

describe("isLocalRendererUrl", () => {
  // Plattformneutral: unter Windows wird daraus z. B. D:\\opt\\orca\\…
  const root = resolve("/opt/orca/resources/app/dist");
  const dir = join(root, "renderer");
  const fileUrl = (...parts: string[]): string => pathToFileURL(join(root, ...parts)).href;

  it("erlaubt Dateien aus dem Renderer-Ordner", () => {
    expect(isLocalRendererUrl(fileUrl("renderer", "settings.html"), dir)).toBe(true);
  });

  it("verbietet Dateien ausserhalb und Ordner mit gleichem Präfix", () => {
    expect(isLocalRendererUrl(fileUrl("main.js"), dir)).toBe(false);
    expect(isLocalRendererUrl(fileUrl("renderer-evil", "x.html"), dir)).toBe(false);
  });

  it("verbietet den Ordner selbst und Pfade mit ..", () => {
    expect(isLocalRendererUrl(pathToFileURL(dir).href, dir)).toBe(false);
    expect(isLocalRendererUrl(`${pathToFileURL(dir).href}/../main.js`, dir)).toBe(false);
  });

  it("verbietet http-URLs", () => {
    expect(isLocalRendererUrl("https://orca.example.ch/", dir)).toBe(false);
  });
});
