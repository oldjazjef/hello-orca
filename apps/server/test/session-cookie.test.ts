import { describe, expect, it } from "vitest";
import { secureCookie } from "../src/auth/session-cookie.service.js";

describe("secureCookie", () => {
  it("is Secure in production over HTTPS", () => {
    expect(secureCookie(true, true)).toBe(true);
  });

  it("is not Secure over plain HTTP, e.g. a server in the home network", () => {
    expect(secureCookie(true, false)).toBe(false);
  });

  it("is never Secure outside production", () => {
    expect(secureCookie(false, true)).toBe(false);
  });
});
