import { CliError } from "./errors.js";
import { normalizeServerUrl } from "./config.js";

export interface JoinLink {
  readonly serverUrl: string;
  readonly token: string;
}

const JOIN_SEGMENT = "/hosts/join/";

/** Splits `https://orca.example.com/hosts/join/<token>` into server URL and registration token (FR-SRV-07). */
export function parseJoinLink(link: string): JoinLink {
  const index = link.lastIndexOf(JOIN_SEGMENT);
  if (index === -1) {
    throw new CliError("This is not a join link. It looks like https://<server>/hosts/join/<token> and is generated in the web UI under \"Hosts\".");
  }
  const token = link.slice(index + JOIN_SEGMENT.length).split(/[?#]/)[0] ?? "";
  if (token === "") {
    throw new CliError("The join link contains no token.");
  }
  return { serverUrl: normalizeServerUrl(link.slice(0, index)), token };
}
