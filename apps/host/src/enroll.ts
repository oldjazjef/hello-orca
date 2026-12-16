import { EnrollHostResponse } from "@orca/protocol";
import { z } from "zod";
import { CliError } from "./errors.js";
import type { JoinLink } from "./link.js";

const ErrorBody = z.object({ message: z.string() });

export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/** `POST /api/hosts/enroll`: exchanges the one-time token for host ID and host token (FR-HOST-02). */
export async function enrollHost(link: JoinLink, name: string, fetchFn: FetchFn = fetch): Promise<EnrollHostResponse> {
  let response: Response;
  try {
    response = await fetchFn(new URL("/api/hosts/enroll", link.serverUrl).toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ registrationToken: link.token, name }),
    });
  } catch (error) {
    throw new CliError(`The server ${link.serverUrl} is not reachable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message = ErrorBody.safeParse(body);
    throw new CliError(`Join rejected (${String(response.status)}): ${message.success ? message.data.message : response.statusText}`);
  }
  const parsed = EnrollHostResponse.safeParse(body);
  if (!parsed.success) {
    throw new CliError("The server sent an unexpected response. Are the server and orca-host on compatible versions?");
  }
  return parsed.data;
}
