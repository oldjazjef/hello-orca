import { createSign } from "node:crypto";
import type { ConnectorDocument, ConnectorManifest } from "@orca/protocol";
import { z } from "zod";
import { extensionOf, FILE_MAX_BYTES, fileToText, isReadableFile } from "../files.js";
import { fetchBytes, fetchJson } from "../http.js";
import { listOf, OptionalText, parseSettings, takeLimit } from "../settings.js";
import { type Connector, type ConnectorContext, ConnectorError, HttpStatusError, type RunSummary } from "../types.js";

export const googleDriveManifest: ConnectorManifest = {
  id: "google-drive",
  name: "Google Drive",
  version: "1.0.0",
  description: "Google Docs, Sheets and Slides (as text) and Word, Markdown, text and HTML files of chosen Drive folders. Sign in with a service account or an OAuth refresh token.",
  capabilities: ["list", "fetch", "changesSince"],
  webhook: true,
  network: { hostFields: [], hosts: ["www.googleapis.com", "oauth2.googleapis.com"] },
  settings: [
    { key: "folderIds", label: "Folder IDs", kind: "textarea", secret: false, required: true, placeholder: "https://drive.google.com/drive/folders/1AbC…", description: "IDs or addresses, one per line. Subfolders are read too." },
    { key: "serviceAccountJson", label: "Service account key (JSON)", kind: "textarea", secret: true, required: false, description: "Share the folders with the service account's e-mail address." },
    { key: "clientId", label: "OAuth client ID", kind: "text", secret: false, required: false, description: "Only for the sign-in with a refresh token." },
    { key: "clientSecret", label: "OAuth client secret", kind: "text", secret: true, required: false },
    { key: "refreshToken", label: "OAuth refresh token", kind: "text", secret: true, required: false, description: "With the scope drive.readonly." },
  ],
};

const Settings = z.object({ folderIds: z.string().min(1), serviceAccountJson: OptionalText, clientId: OptionalText, clientSecret: OptionalText, refreshToken: OptionalText });
const LABELS = { folderIds: "Folder IDs", serviceAccountJson: "Service account key (JSON)", clientId: "OAuth client ID", clientSecret: "OAuth client secret", refreshToken: "OAuth refresh token" };

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/drive/v3";
const SCOPE = "https://www.googleapis.com/auth/drive.readonly";
const FOLDER = "application/vnd.google-apps.folder";
/** How Google's own formats are exported. */
const EXPORTS: Readonly<Record<string, string>> = {
  "application/vnd.google-apps.document": "text/markdown",
  "application/vnd.google-apps.spreadsheet": "text/csv",
  "application/vnd.google-apps.presentation": "text/plain",
};
const MAX_FOLDERS = 500;

const Token = z.object({ access_token: z.string() });
const ServiceAccount = z.object({ client_email: z.string(), private_key: z.string() });
const File = z.object({ id: z.string(), name: z.string(), mimeType: z.string(), modifiedTime: z.string(), webViewLink: z.string().optional(), size: z.string().optional() });
const FileList = z.object({ files: z.array(File), nextPageToken: z.string().optional() });
type File = z.output<typeof File>;

const base64url = (value: string): string => Buffer.from(value, "utf8").toString("base64url");

/** The signed JWT a service account exchanges for an access token. */
function assertion(json: string, now: Date): string {
  let account: z.output<typeof ServiceAccount>;
  try {
    account = ServiceAccount.parse(JSON.parse(json));
  } catch {
    throw new ConnectorError('"Service account key (JSON)" is not the JSON file of a service account.');
  }
  const issued = Math.floor(now.getTime() / 1000);
  const unsigned = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: TOKEN_URL, iat: issued, exp: issued + 3600 }))}`;
  try {
    return `${unsigned}.${createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url")}`;
  } catch {
    throw new ConnectorError("The private key of the service account cannot be read.");
  }
}

async function signIn(ctx: ConnectorContext, settings: z.output<typeof Settings>): Promise<Record<string, string>> {
  let body: URLSearchParams;
  if (settings.serviceAccountJson !== undefined) {
    body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: assertion(settings.serviceAccountJson, ctx.now()) });
  } else if (settings.refreshToken !== undefined && settings.clientId !== undefined && settings.clientSecret !== undefined) {
    body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: settings.refreshToken, client_id: settings.clientId, client_secret: settings.clientSecret });
  } else {
    throw new ConnectorError("Give either the service account key, or the OAuth client ID, client secret and refresh token.");
  }
  try {
    const token = await fetchJson(ctx, TOKEN_URL, Token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
    return { authorization: `Bearer ${token.access_token}` };
  } catch (error: unknown) {
    if (error instanceof HttpStatusError && (error.status === 400 || error.status === 401)) {
      throw new ConnectorError("Google rejected the sign-in. Check the service account key or the refresh token.");
    }
    throw error;
  }
}

/** The ID in a folder address, or the value itself. */
export function driveFolderId(value: string): string {
  const id = /\/folders\/([A-Za-z0-9_-]+)/.exec(value)?.[1] ?? value.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new ConnectorError(`"${value}" is not a Drive folder ID.`);
  }
  return id;
}

async function listFolder(ctx: ConnectorContext, auth: Record<string, string>, folderId: string): Promise<File[]> {
  const files: File[] = [];
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`,
      fields: "nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink,size)",
      pageSize: "200",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
      ...(pageToken === undefined ? {} : { pageToken }),
    });
    const page: z.output<typeof FileList> = await fetchJson(ctx, `${API}/files?${params.toString()}`, FileList, { headers: auth });
    files.push(...page.files);
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return files;
}

function wanted(file: File): boolean {
  return file.mimeType in EXPORTS || isReadableFile(file.name);
}

async function readFile(ctx: ConnectorContext, auth: Record<string, string>, file: File): Promise<ConnectorDocument | null> {
  const exportAs = EXPORTS[file.mimeType];
  let text: string | undefined;
  if (exportAs !== undefined) {
    text = (await fetchBytes(ctx, `${API}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(exportAs)}`, { headers: auth })).toString("utf8");
  } else if (Number(file.size ?? "0") > FILE_MAX_BYTES) {
    ctx.log(`Skipped "${file.name}": larger than 10 MB.`);
    return null;
  } else {
    text = fileToText(file.name, await fetchBytes(ctx, `${API}/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`, { headers: auth }), file.webViewLink);
  }
  if (text === undefined) {
    ctx.log(`Skipped "${file.name}": not readable.`);
    return null;
  }
  return {
    externalId: file.id,
    title: file.name.slice(0, 500),
    url: file.webViewLink ?? null,
    updatedAt: new Date(file.modifiedTime).toISOString(),
    mime: "text/markdown",
    // Google Docs exports start with their own heading.
    content: (exportAs === "text/markdown" || extensionOf(file.name) === "md" ? text : `# ${file.name}\n\n${text}`).slice(0, 399_000),
    metadata: { links: [], labels: [], requirementHint: false, extra: { mimeType: file.mimeType } },
    deleted: false,
  };
}

export const googleDriveConnector: Connector = {
  manifest: googleDriveManifest,

  async *run(ctx: ConnectorContext): AsyncGenerator<ConnectorDocument, RunSummary> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const folders = listOf(settings.folderIds).map(driveFolderId);
    const auth = await signIn(ctx, settings);
    const candidates: File[] = [];
    const visited = new Set<string>();
    while (folders.length > 0 && visited.size < MAX_FOLDERS) {
      const folder = folders.shift() ?? "";
      if (visited.has(folder)) {
        continue;
      }
      visited.add(folder);
      for (const file of await listFolder(ctx, auth, folder)) {
        if (file.mimeType === FOLDER) {
          folders.push(file.id);
        } else if (wanted(file) && (ctx.cursor === null || file.modifiedTime > ctx.cursor)) {
          candidates.push(file);
        }
      }
    }
    candidates.sort((a, b) => a.modifiedTime.localeCompare(b.modifiedTime) || a.id.localeCompare(b.id));
    const take = candidates.slice(0, takeLimit(ctx));
    const truncated = candidates.length > take.length || folders.length > 0;
    let cursor = ctx.cursor;
    for (const file of take) {
      const document = await readFile(ctx, auth, file);
      if (document !== null) {
        yield document;
      }
      cursor = file.modifiedTime;
    }
    return { cursor, complete: ctx.cursor === null && !truncated };
  },

  async fetchOne(ctx: ConnectorContext, externalId: string): Promise<ConnectorDocument | null> {
    const settings = parseSettings(ctx, Settings, LABELS);
    const auth = await signIn(ctx, settings);
    try {
      const file = await fetchJson(ctx, `${API}/files/${encodeURIComponent(externalId)}?fields=id,name,mimeType,modifiedTime,webViewLink,size&supportsAllDrives=true`, File, { headers: auth });
      return wanted(file) ? await readFile(ctx, auth, file) : null;
    } catch (error: unknown) {
      if (error instanceof HttpStatusError && error.status === 404) {
        return null;
      }
      throw error;
    }
  },
};
