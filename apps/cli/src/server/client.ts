import { z } from "zod";
import { CliError, EXIT } from "../errors.js";

const ErrorBody = z.looseObject({ message: z.union([z.string(), z.array(z.string())]) });
const SESSION_COOKIE = /(?:^|[;,]\s*)orca_session=([^;]+)/;

/** The hello-orca REST API as the web app uses it, with the session cookie. Every answer goes through its schema. */
export class ApiClient {
  constructor(
    readonly url: string,
    private readonly token?: string,
  ) {}

  private async send(path: string, body?: unknown): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(`${this.url}/api/${path}`, {
        method: body === undefined ? "GET" : "POST",
        redirect: "error",
        headers: {
          ...(this.token === undefined ? {} : { cookie: `orca_session=${this.token}` }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      throw new CliError(`Cannot reach ${this.url}: ${error instanceof Error ? error.message : String(error)}`, EXIT.failed);
    }
    if (!response.ok) {
      const parsed = ErrorBody.safeParse(await response.json().catch(() => undefined));
      const detail = parsed.success ? [parsed.data.message].flat().join(" ") : response.statusText;
      const hint = response.status === 401 && this.token !== undefined ? " Sign in again with `hello-orca server login`." : "";
      throw new CliError(`${String(response.status)}: ${detail}${hint}`, EXIT.failed);
    }
    return response;
  }

  async get<T>(schema: z.ZodType<T>, path: string): Promise<T> {
    return schema.parse(await (await this.send(path)).json());
  }

  async post<T>(schema: z.ZodType<T>, path: string, body: unknown = {}): Promise<T> {
    return schema.parse(await (await this.send(path, body)).json());
  }

  /** Signs in and returns the session token. */
  async login(email: string, password: string): Promise<string> {
    const response = await this.send("auth/login", { email, password });
    const token = SESSION_COOKIE.exec(response.headers.getSetCookie().join("; "))?.[1];
    if (token === undefined) {
      throw new CliError("The server did not return a session.", EXIT.failed);
    }
    return token;
  }
}
