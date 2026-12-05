import { CliError } from "./errors.js";
import { normalizeServerUrl } from "./config.js";

export interface JoinLink {
  readonly serverUrl: string;
  readonly token: string;
}

const JOIN_SEGMENT = "/hosts/join/";

/** Zerlegt `https://orca.example.com/hosts/join/<token>` in Server-URL und Registrierungs-Token (FR-SRV-07). */
export function parseJoinLink(link: string): JoinLink {
  const index = link.lastIndexOf(JOIN_SEGMENT);
  if (index === -1) {
    throw new CliError("Das ist kein Join-Link. Er sieht aus wie https://<server>/hosts/join/<token> und wird im Web-UI unter «Hosts» erzeugt.");
  }
  const token = link.slice(index + JOIN_SEGMENT.length).split(/[?#]/)[0] ?? "";
  if (token === "") {
    throw new CliError("Der Join-Link enthält kein Token.");
  }
  return { serverUrl: normalizeServerUrl(link.slice(0, index)), token };
}
