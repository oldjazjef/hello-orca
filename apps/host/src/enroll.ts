import { EnrollHostResponse } from "@orca/protocol";
import { z } from "zod";
import { CliError } from "./errors.js";
import type { JoinLink } from "./link.js";

const ErrorBody = z.object({ message: z.string() });

export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/** `POST /api/hosts/enroll`: tauscht den einmaligen Token gegen Host-ID und Host-Token (FR-HOST-02). */
export async function enrollHost(link: JoinLink, name: string, fetchFn: FetchFn = fetch): Promise<EnrollHostResponse> {
  let response: Response;
  try {
    response = await fetchFn(new URL("/api/hosts/enroll", link.serverUrl).toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ registrationToken: link.token, name }),
    });
  } catch (error) {
    throw new CliError(`Der Server ${link.serverUrl} ist nicht erreichbar: ${error instanceof Error ? error.message : String(error)}`);
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message = ErrorBody.safeParse(body);
    throw new CliError(`Beitritt abgelehnt (${String(response.status)}): ${message.success ? message.data.message : response.statusText}`);
  }
  const parsed = EnrollHostResponse.safeParse(body);
  if (!parsed.success) {
    throw new CliError("Der Server hat eine unerwartete Antwort gesendet. Sind Server und orca-host in kompatiblen Versionen?");
  }
  return parsed.data;
}
