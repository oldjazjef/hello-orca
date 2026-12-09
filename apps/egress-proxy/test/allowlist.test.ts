import { describe, expect, it } from "vitest";
import { hostAllowed, isHostname, normalizeHost, parseAllowlist } from "../src/allowlist.js";

describe("hostAllowed", () => {
  const allow = ["api.example.com", "*.cdn.example.org"];

  it("erlaubt exakte Einträge, aber keine Subdomains davon", () => {
    expect(hostAllowed(allow, "api.example.com")).toBe(true);
    expect(hostAllowed(allow, "x.api.example.com")).toBe(false);
    expect(hostAllowed(allow, "example.com")).toBe(false);
  });

  it("erlaubt mit *.suffix jede Subdomain, nicht den Suffix selbst", () => {
    expect(hostAllowed(allow, "a.cdn.example.org")).toBe(true);
    expect(hostAllowed(allow, "a.b.cdn.example.org")).toBe(true);
    expect(hostAllowed(allow, "cdn.example.org")).toBe(false);
  });

  it("verwechselt keine ähnlich endenden Namen", () => {
    expect(hostAllowed(allow, "evilcdn.example.org")).toBe(false);
    expect(hostAllowed(allow, "api.example.com.evil.net")).toBe(false);
    expect(hostAllowed(["*.example.org", "example.org"], "example.org")).toBe(true);
  });
});

describe("Hostnamen", () => {
  it("normalisiert Gross-/Kleinschreibung und den Punkt am Ende", () => {
    expect(normalizeHost("API.Example.COM.")).toBe("api.example.com");
  });

  it("erkennt IP-Literale und Unsinn als ungültig", () => {
    for (const host of ["127.0.0.1", "10.0.0.1", "::1", "[::1]", "localhost", "a_b.example.com", "a..example.com", "-a.example.com", "*.example.com", ""]) {
      expect(isHostname(host)).toBe(false);
    }
    expect(isHostname("registry.npmjs.org")).toBe(true);
  });

  it("liest die Allowlist aus JSON und verwirft ungültige Einträge", () => {
    expect(parseAllowlist(JSON.stringify(["a.example.com", "*.b.example.com", "10.0.0.1", "*.com", 3]))).toEqual(["a.example.com", "*.b.example.com"]);
    expect(parseAllowlist(undefined)).toEqual([]);
    expect(() => parseAllowlist("{}")).toThrow();
  });
});
