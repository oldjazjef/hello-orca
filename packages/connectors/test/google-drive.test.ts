import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { driveFolderId, googleDriveConnector } from "../src/connectors/google-drive.js";
import { collect, context, json, mockFetch } from "./helpers.js";

const settings = { folderIds: "https://drive.google.com/drive/folders/root1" };
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
const secrets = { serviceAccountJson: JSON.stringify({ client_email: "bot@acme.iam.gserviceaccount.com", private_key: privateKey }) };

const file = (id: string, name: string, mimeType: string, modifiedTime: string) => ({ id, name, mimeType, modifiedTime, webViewLink: `https://drive.google.com/file/d/${id}` });

function drive() {
  return mockFetch(
    (request) => (request.url === "https://oauth2.googleapis.com/token" ? json({ access_token: "g-token" }) : undefined),
    (request) => {
      if (!request.url.startsWith("https://www.googleapis.com/drive/v3/files?")) {
        return undefined;
      }
      const query = new URL(request.url).searchParams.get("q") ?? "";
      return query.startsWith("'root1'")
        ? json({ files: [file("sub", "Sub", "application/vnd.google-apps.folder", "2026-01-01T00:00:00.000Z"), file("doc", "Plan", "application/vnd.google-apps.document", "2026-02-01T00:00:00.000Z"), file("img", "a.png", "image/png", "2026-02-02T00:00:00.000Z")] })
        : json({ files: [file("txt", "notes.txt", "text/plain", "2026-01-15T00:00:00.000Z")] });
    },
    (request) => (request.url.endsWith("/files/doc/export?mimeType=text%2Fmarkdown") ? new Response("# Plan\n\nShip in May") : undefined),
    (request) => (request.url.includes("/files/txt?alt=media") ? new Response("hello") : undefined),
  );
}

describe("google drive connector", () => {
  it("signs a service account assertion and reads folders recursively", async () => {
    const { fetch, requests } = drive();
    const result = await collect(googleDriveConnector, context({ settings, secrets, fetch }));
    expect(result.documents.map((document) => document.title)).toEqual(["notes.txt", "Plan"]);
    expect(result.documents[1]?.content).toBe("# Plan\n\nShip in May");
    expect(result).toMatchObject({ complete: true, cursor: "2026-02-01T00:00:00.000Z" });
    const assertion = new URLSearchParams(requests[0]?.body ?? "").get("assertion") ?? "";
    const [header, claims, signature] = assertion.split(".");
    expect(verify("RSA-SHA256", Buffer.from(`${header ?? ""}.${claims ?? ""}`), publicKey, Buffer.from(signature ?? "", "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(claims ?? "", "base64url").toString())).toMatchObject({ iss: "bot@acme.iam.gserviceaccount.com", scope: "https://www.googleapis.com/auth/drive.readonly" });
    expect(requests[1]?.headers["authorization"]).toBe("Bearer g-token");
  });

  it("changesSince: only files modified after the cursor, with a refresh token", async () => {
    const { fetch, requests } = drive();
    const result = await collect(googleDriveConnector, context({ settings: { ...settings, clientId: "cid" }, secrets: { clientSecret: "cs-secret", refreshToken: "rt-secret" }, fetch, cursor: "2026-01-20T00:00:00.000Z" }));
    expect(result.documents.map((document) => document.externalId)).toEqual(["doc"]);
    expect(requests[0]?.body).toContain("grant_type=refresh_token");
    expect(result.complete).toBe(false);
  });

  it("needs credentials and a folder ID", async () => {
    await expect(collect(googleDriveConnector, context({ settings, secrets: {}, fetch: drive().fetch }))).rejects.toThrow(/Give either/);
    await expect(collect(googleDriveConnector, context({ settings, secrets: { serviceAccountJson: "{}" }, fetch: drive().fetch }))).rejects.toThrow(/not the JSON file/);
    expect(() => driveFolderId("a b'")).toThrow(/not a Drive folder/);
  });
});
