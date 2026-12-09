import { BlockList, isIP } from "node:net";

// Adressen, zu denen der Proxy nie verbindet, auch wenn der Name erlaubt ist: Loopback, private Netze, Link-Local
// (inklusive Cloud-Metadaten 169.254.169.254), CGNAT, Multicast und reservierte Bereiche. So führt ein erlaubter Name,
// der per DNS auf eine interne Adresse zeigt (DNS-Rebinding), nicht ins interne Netz.

const forbidden = new BlockList();
const V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8], // «dieses Netz», inklusive 0.0.0.0
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // Link-Local, Cloud-Metadaten
  ["172.16.0.0", 12],
  ["192.0.0.0", 24], // IETF-Protokollzuweisungen
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // Benchmarks
  ["224.0.0.0", 4], // Multicast
  ["240.0.0.0", 4], // reserviert, inklusive 255.255.255.255
];
for (const [network, prefix] of V4) {
  forbidden.addSubnet(network, prefix, "ipv4");
}
const V6: readonly (readonly [string, number])[] = [
  ["::", 128], // nicht angegeben
  ["::1", 128], // Loopback
  ["fc00::", 7], // Unique Local
  ["fe80::", 10], // Link-Local
  ["fec0::", 10], // Site-Local (veraltet)
  ["ff00::", 8], // Multicast
  ["100::", 64], // Discard-Präfix
];
for (const [network, prefix] of V6) {
  forbidden.addSubnet(network, prefix, "ipv6");
}

/** Die IPv4-Adresse, die eine IPv6-Adresse einbettet (`::ffff:a.b.c.d`, `64:ff9b::/96`, `::a.b.c.d`), sonst `undefined`. */
function embeddedV4(address: string): string | undefined {
  const groups = expandV6(address);
  if (groups === undefined) {
    return undefined;
  }
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0);
  const nat64 = g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  if (!mapped && !nat64) {
    return undefined;
  }
  const high = g6 ?? 0;
  const low = g7 ?? 0;
  return `${String(high >> 8)}.${String(high & 0xff)}.${String(low >> 8)}.${String(low & 0xff)}`;
}

/** Zerlegt eine IPv6-Adresse in acht 16-Bit-Gruppen; `undefined` bei ungültiger Eingabe. */
function expandV6(address: string): number[] | undefined {
  let text = address.split("%")[0] ?? address;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted?.[1] !== undefined) {
    const parts = dotted[1].split(".").map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part > 255)) {
      return undefined;
    }
    const [a = 0, b = 0, c = 0, d = 0] = parts;
    text = `${text.slice(0, -dotted[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const head = (halves[0] ?? "") === "" ? [] : (halves[0] ?? "").split(":");
  const tail = halves.length === 2 && (halves[1] ?? "") !== "" ? (halves[1] ?? "").split(":") : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 1 && head.length !== 8) || missing < 0) {
    return undefined;
  }
  const all = [...head, ...(halves.length === 2 ? Array<string>(missing).fill("0") : []), ...tail];
  const numbers = all.map((group) => (/^[0-9a-f]{1,4}$/i.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  return numbers.length === 8 && numbers.every((value) => !Number.isNaN(value)) ? numbers : undefined;
}

/** `true`, wenn der Proxy zu dieser Adresse nicht verbinden darf. Unlesbare Adressen gelten als verboten. */
export function isForbiddenAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    return forbidden.check(address, "ipv4");
  }
  if (family === 6) {
    const v4 = embeddedV4(address);
    return v4 === undefined ? forbidden.check(address, "ipv6") : isForbiddenAddress(v4);
  }
  return true;
}
