import { describe, expect, it } from "vitest";
import { isForbiddenAddress } from "../src/address.js";

describe("isForbiddenAddress", () => {
  it.each([
    "0.0.0.0",
    "127.0.0.1",
    "127.255.255.254",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.255.255",
    "224.0.0.1",
    "239.255.255.250",
    "255.255.255.255",
    "198.18.0.1",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:a9fe:a9fe",
    "64:ff9b::7f00:1",
    "abc",
  ])("sperrt %s", (address) => {
    expect(isForbiddenAddress(address)).toBe(true);
  });

  it.each(["1.1.1.1", "8.8.8.8", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "169.253.1.1", "198.51.100.10", "2606:4700:4700::1111", "2001:4860:4860::8888", "::ffff:8.8.8.8"])("erlaubt %s", (address) => {
    expect(isForbiddenAddress(address)).toBe(false);
  });
});
