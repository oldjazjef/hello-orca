import { lookup } from "node:dns/promises";
import { connect } from "node:net";
import { parseAllowlist } from "./allowlist.js";
import { isForbiddenAddress } from "./address.js";
import { createProxy } from "./proxy.js";

// Start des Egress-Proxys im Container: Die Allowlist steht als JSON-Liste in ORCA_EGRESS_ALLOW, der Port in ORCA_EGRESS_PORT
// (Vorgabe 3128). Jede Entscheidung geht als JSON-Zeile auf die Standardausgabe.

const allow = parseAllowlist(process.env["ORCA_EGRESS_ALLOW"]);
const port = Number(process.env["ORCA_EGRESS_PORT"] ?? "3128");

const server = createProxy({
  allow,
  lookup: async (host) => (await lookup(host, { all: true, order: "verbatim" })).map((entry) => entry.address),
  isForbidden: isForbiddenAddress,
  connect: (address, targetPort) =>
    new Promise((resolve, reject) => {
      const socket = connect({ host: address, port: targetPort });
      socket.setTimeout(15_000);
      socket.once("timeout", () => {
        socket.destroy(new Error("Zeitüberschreitung"));
      });
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.setTimeout(0);
        socket.off("error", reject);
        resolve(socket);
      });
    }),
  log: (decision) => {
    console.log(JSON.stringify(decision));
  },
});

server.listen(port, "0.0.0.0", () => {
  console.log(JSON.stringify({ ts: new Date().toISOString(), event: "start", port, allow: allow.length }));
});

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    server.close();
    server.closeAllConnections();
    process.exit(0);
  });
}
