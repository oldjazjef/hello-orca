import { describe, expect, it } from "vitest";
import { isAppUrl, isExternalHttpUrl, isLocalRendererUrl } from "../src/navigation.js";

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
  const dir = "/opt/orca/resources/app/dist/renderer";

  it("erlaubt Dateien aus dem Renderer-Ordner", () => {
    expect(isLocalRendererUrl("file:///opt/orca/resources/app/dist/renderer/settings.html", dir)).toBe(true);
  });

  it("verbietet Dateien ausserhalb und Ordner mit gleichem Präfix", () => {
    expect(isLocalRendererUrl("file:///opt/orca/resources/app/dist/main.js", dir)).toBe(false);
    expect(isLocalRendererUrl("file:///opt/orca/resources/app/dist/renderer-evil/x.html", dir)).toBe(false);
  });

  it("verbietet http-URLs", () => {
    expect(isLocalRendererUrl("https://orca.example.ch/", dir)).toBe(false);
  });
});
