import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { KnowledgeApi, knowledgeExportUrl } from "./knowledge-api";
import { asOfOf } from "./knowledge-time-bar";
import { KNOWLEDGE_URL, listResponse, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

describe("time travel and export", () => {
  const base = { kind: "project", workspaceId: WORKSPACE_ID, projectId: PROJECT_ID } as const;

  it("accepts only real dates before today", () => {
    expect(asOfOf("2026-03-01", "2026-12-21")).toBe("2026-03-01");
    expect(asOfOf("2026-12-21", "2026-12-21")).toBeUndefined();
    expect(asOfOf("2027-01-01", "2026-12-21")).toBeUndefined();
    expect(asOfOf("2026-02-31", "2026-12-21")).toBeUndefined();
    expect(asOfOf("yesterday", "2026-12-21")).toBeUndefined();
    expect(asOfOf(null, "2026-12-21")).toBeUndefined();
  });

  it("passes the date to list, detail and graph requests", () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const api = TestBed.inject(KnowledgeApi);
    const http = TestBed.inject(HttpTestingController);
    api.list({ ...base, asOf: "2026-03-01" }, { q: "tls" }).subscribe();
    const list = http.expectOne((request) => request.url === KNOWLEDGE_URL);
    expect(list.request.params.get("asOf")).toBe("2026-03-01");
    expect(list.request.params.get("q")).toBe("tls");
    list.flush(listResponse([]));
    api.graph({ ...base, asOf: "2026-03-01" }).subscribe();
    expect(http.expectOne((request) => request.url === `${KNOWLEDGE_URL}/graph`).request.params.get("asOf")).toBe("2026-03-01");
    api.get({ ...base, asOf: "2026-03-01" }, "e1").subscribe();
    expect(http.expectOne((request) => request.url === `${KNOWLEDGE_URL}/e1`).request.params.get("asOf")).toBe("2026-03-01");
  });

  it("builds the download link of the vault", () => {
    expect(knowledgeExportUrl(base, false)).toBe(`${KNOWLEDGE_URL}/export.zip`);
    expect(knowledgeExportUrl({ kind: "instance" }, true)).toBe("/api/knowledge/export.zip?includeProposed=true");
  });
});
