import { describe, expect, it } from "vitest";
import { deniedHostsNote, parseDeniedHosts } from "../src/egress.js";
import { egressNetworkArgs, egressProxyArgs, egressProxyUrl, proxyEnv } from "../src/docker.js";

const line = (host: string, reason: string, event = "deny"): string => JSON.stringify({ ts: "t", event, method: "CONNECT", host, port: 443, reason });

describe("parseDeniedHosts", () => {
  it("counts rejected hosts, most frequent first, and skips allowed, unreadable and DNS errors", () => {
    const logs = [line("a.example.com", "not_allowed"), line("b.example.com", "not_allowed"), line("b.example.com", "not_allowed"), line("c.example.com", "allow", "allow"), "{broken", "", line("d.example.com", "dns_failed"), line("169.254.169.254", "ip_literal")].join("\n");
    expect(parseDeniedHosts(logs)).toEqual([
      { host: "b.example.com", count: 2, allowable: true },
      { host: "169.254.169.254", count: 1, allowable: false },
      { host: "a.example.com", count: 1, allowable: true },
    ]);
  });
});

describe("deniedHostsNote", () => {
  it("names nothing if nothing was blocked", () => {
    expect(deniedHostsNote([])).toBeUndefined();
  });

  it("names hosts with count and the note about the plugin", () => {
    expect(deniedHostsNote([{ host: "example.com", count: 3, allowable: true }])).toBe("Network: blocked: example.com (3×) — approve in the \"Network\" plugin");
  });

  it("separates approvable hosts from those blocked on principle and shortens long lists", () => {
    const many = Array.from({ length: 10 }, (_, index) => ({ host: `h${String(index)}.example.com`, count: 1, allowable: true }));
    const note = deniedHostsNote([...many, { host: "10.0.0.1", count: 2, allowable: false }]);
    expect(note).toContain("and 2 more");
    expect(note).toContain("blocked (IP addresses, internal addresses, other ports): 10.0.0.1 (2×)");
  });

  it("replaces control characters in the hostname", () => {
    expect(deniedHostsNote([{ host: "a\u001b[31mb", count: 1, allowable: true }])).not.toContain("\u001b");
  });
});

describe("Docker arguments of the egress proxy", () => {
  it("creates an internal network with labels", () => {
    expect(egressNetworkArgs("r1")).toEqual(["network", "create", "--internal", "--label", "orca.egress-network=true", "--label", "orca.runner-id=r1", "orca-net-r1"]);
  });

  it("starts the proxy hardened, in the internal network, without orca.managed", () => {
    const args = egressProxyArgs({ runnerId: "r1", image: "orca-runner", allow: ["a.example.com"] });
    expect(args.slice(0, 2)).toEqual(["run", "--detach"]);
    for (const expected of [["--network", "orca-net-r1"], ["--name", "orca-proxy-r1"], ["--cap-drop", "ALL"], ["--security-opt", "no-new-privileges"], ["--memory", "128m"], ["--pids-limit", "128"], ["--entrypoint", "node"], ["--env", 'ORCA_EGRESS_ALLOW=["a.example.com"]']]) {
      const index = args.indexOf(expected[0] ?? "");
      expect(args.slice(index, index + 2)).toEqual(expected);
    }
    expect(args).toContain("--read-only");
    expect(args.join(" ")).not.toContain("orca.managed");
    expect(args.slice(-2)).toEqual(["orca-runner", "/opt/orca/egress-proxy/dist/index.js"]);
  });

  it("sets the proxy environment with the container name as address", () => {
    expect(egressProxyUrl("r1")).toBe("http://orca-proxy-r1:3128");
    expect(proxyEnv(egressProxyUrl("r1"))).toMatchObject({ HTTPS_PROXY: "http://orca-proxy-r1:3128", NO_PROXY: "localhost,127.0.0.1" });
  });

  it("makes Node's own fetch use the proxy, so that Corepack can download pnpm and yarn", () => {
    expect(proxyEnv(egressProxyUrl("r1"))).toMatchObject({ NODE_USE_ENV_PROXY: "1" });
  });
});
