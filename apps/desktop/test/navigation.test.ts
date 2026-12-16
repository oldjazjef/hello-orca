import { describe, expect, it } from "vitest";
import { isAppUrl, isExternalHttpUrl, isLocalRendererUrl } from "../src/navigation.js";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

describe("isAppUrl", () => {
  const origin = "https://orca.example.ch";

  it("allows pages on the same origin", () => {
    expect(isAppUrl("https://orca.example.ch/workspaces/1", origin)).toBe(true);
    expect(isAppUrl("https://orca.example.ch/", origin)).toBe(true);
  });

  it("forbids other hosts, ports and schemes", () => {
    expect(isAppUrl("https://evil.example.ch/", origin)).toBe(false);
    expect(isAppUrl("https://orca.example.ch.evil.test/", origin)).toBe(false);
    expect(isAppUrl("https://orca.example.ch:8443/", origin)).toBe(false);
    expect(isAppUrl("http://orca.example.ch/", origin)).toBe(false);
  });

  it("forbids file URLs and invalid input", () => {
    expect(isAppUrl("file:///etc/passwd", origin)).toBe(false);
    expect(isAppUrl("not a url", origin)).toBe(false);
    expect(isAppUrl("https://orca.example.ch/", "")).toBe(false);
  });
});

describe("isExternalHttpUrl", () => {
  it("recognizes http and https", () => {
    expect(isExternalHttpUrl("https://example.org/doku")).toBe(true);
    expect(isExternalHttpUrl("http://example.org")).toBe(true);
  });

  it("rejects other schemes and invalid input", () => {
    expect(isExternalHttpUrl("file:///C:/Windows/system.ini")).toBe(false);
    expect(isExternalHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isExternalHttpUrl("mailto:a@b.ch")).toBe(false);
    expect(isExternalHttpUrl("kein link")).toBe(false);
  });
});

describe("isLocalRendererUrl", () => {
  // Platform-neutral: on Windows this becomes e.g. D:\\opt\\orca\\…
  const root = resolve("/opt/orca/resources/app/dist");
  const dir = join(root, "renderer");
  const fileUrl = (...parts: string[]): string => pathToFileURL(join(root, ...parts)).href;

  it("allows files from the renderer folder", () => {
    expect(isLocalRendererUrl(fileUrl("renderer", "settings.html"), dir)).toBe(true);
  });

  it("forbids files outside and folders with the same prefix", () => {
    expect(isLocalRendererUrl(fileUrl("main.js"), dir)).toBe(false);
    expect(isLocalRendererUrl(fileUrl("renderer-evil", "x.html"), dir)).toBe(false);
  });

  it("forbids the folder itself and paths with ..", () => {
    expect(isLocalRendererUrl(pathToFileURL(dir).href, dir)).toBe(false);
    expect(isLocalRendererUrl(`${pathToFileURL(dir).href}/../main.js`, dir)).toBe(false);
  });

  it("forbids http URLs", () => {
    expect(isLocalRendererUrl("https://orca.example.ch/", dir)).toBe(false);
  });
});
