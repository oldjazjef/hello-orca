import {
  CreateRegistrationTokenResponse,
  EnrollHostResponse,
  type HelloMessage,
  HOST_CONNECT_PATH,
  HOST_PROTOCOL_VERSION,
  type HostToServerMessage,
  parseWireMessage,
  ServerToHostMessage,
} from "@orca/protocol";
import { WebSocket } from "ws";
import type { TestServer } from "./helpers.js";

/** Ein Test-Host: verbindet sich per WebSocket und sammelt die geparsten Nachrichten des Servers. */
export class TestHostSocket {
  readonly messages: ServerToHostMessage[] = [];
  closeCode: number | undefined;
  private readonly waiters: (() => void)[] = [];

  private constructor(private readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const text = Buffer.isBuffer(data) ? data.toString("utf8") : "";
      const parsed = parseWireMessage(ServerToHostMessage, text);
      if (parsed === undefined) {
        throw new Error(`Ungültige Server-Nachricht: ${text}`);
      }
      this.messages.push(parsed);
      this.notify();
    });
    ws.on("close", (code) => {
      this.closeCode = code;
      this.notify();
    });
  }

  static async connect(baseUrl: string): Promise<TestHostSocket> {
    const ws = new WebSocket(`${baseUrl.replace(/^http/, "ws")}${HOST_CONNECT_PATH}`);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => {
        resolve();
      });
      ws.once("error", reject);
    });
    return new TestHostSocket(ws);
  }

  send(message: HostToServerMessage | Record<string, unknown>): void {
    this.ws.send(JSON.stringify(message));
  }

  /** Wartet, bis eine Nachricht des Typs eingetroffen ist, und liefert die erste dieses Typs. */
  async waitFor<T extends ServerToHostMessage["type"]>(type: T, timeoutMs = 3000): Promise<Extract<ServerToHostMessage, { type: T }>> {
    const isType = (message: ServerToHostMessage): message is Extract<ServerToHostMessage, { type: T }> => message.type === type;
    await this.until(() => this.messages.some(isType), timeoutMs, `Nachricht ${type}`);
    const found = this.messages.find(isType);
    if (found === undefined) {
      throw new Error("unerreichbar");
    }
    return found;
  }

  async waitForClose(timeoutMs = 3000): Promise<number> {
    await this.until(() => this.closeCode !== undefined, timeoutMs, "Schliessen der Verbindung");
    return this.closeCode ?? 0;
  }

  close(): void {
    this.ws.close();
  }

  private until(condition: () => boolean, timeoutMs: number, what: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Zeitüberschreitung beim Warten auf ${what}`));
      }, timeoutMs);
      const check = (): void => {
        if (condition()) {
          clearTimeout(timer);
          resolve();
        } else {
          this.waiters.push(check);
        }
      };
      check();
    });
  }

  private notify(): void {
    const pending = this.waiters.splice(0);
    for (const waiter of pending) {
      waiter();
    }
  }
}

export interface EnrolledHost {
  readonly hostId: string;
  readonly hostToken: string;
}

/** Erzeugt einen Registrierungs-Token und tauscht ihn gegen ein Host-Token (wie `orca-host join`). */
export async function enrollHost(server: TestServer, cookie: string, workspaceId: string, name = "Test-Host"): Promise<EnrolledHost> {
  const tokenRes = await server.request("POST", `/api/workspaces/${workspaceId}/hosts/registration-tokens`, { body: {}, cookie });
  if (tokenRes.status !== 201) {
    throw new Error(`Token fehlgeschlagen: ${String(tokenRes.status)}`);
  }
  const registrationToken = registrationTokenOf(CreateRegistrationTokenResponse.parse(tokenRes.body).join);
  const res = await server.request("POST", "/api/hosts/enroll", { body: { registrationToken, name } });
  if (res.status !== 201) {
    throw new Error(`Enrollment fehlgeschlagen: ${String(res.status)}`);
  }
  const parsed = EnrollHostResponse.parse(res.body);
  return { hostId: parsed.hostId, hostToken: parsed.hostToken };
}

/** Das Token am Ende eines `orca-host join <url>/hosts/join/<token>`-Befehls. */
export function registrationTokenOf(join: string): string {
  const token = join.split("/hosts/join/")[1];
  if (token === undefined) {
    throw new Error("Join-Befehl ohne Token");
  }
  return token;
}

export function helloFor(host: EnrolledHost, overrides: Partial<HelloMessage> = {}): HelloMessage {
  return {
    type: "hello",
    protocolVersion: HOST_PROTOCOL_VERSION,
    hostId: host.hostId,
    token: host.hostToken,
    version: "0.0.0-test",
    capabilities: [{ name: "claude", version: "2.0.0" }],
    resources: { cpus: 4, memoryMb: 8192 },
    runners: [],
    ...overrides,
  };
}

/** Verbindet einen Test-Host und wartet auf das `welcome`. */
export async function connectHost(server: TestServer, host: EnrolledHost): Promise<TestHostSocket> {
  const socket = await TestHostSocket.connect(server.baseUrl);
  socket.send(helloFor(host));
  await socket.waitFor("welcome");
  return socket;
}
