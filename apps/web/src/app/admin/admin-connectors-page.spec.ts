import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import type { ConnectorInfo } from "@orca/protocol";
import { confluenceInfo, obsidianInfo } from "../knowledge/knowledge-connectors-test-helpers";
import { hostElement } from "../test-dom";
import { AdminConnectorsPage } from "./admin-connectors-page";

const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const MANIFEST = JSON.stringify({ id: "my-wiki", name: "My wiki", version: "1.2.3", capabilities: ["list", "fetch"], settings: [], network: { hostFields: [], hosts: [] } });

function externalInfo(): ConnectorInfo {
  return {
    manifest: { ...confluenceInfo().manifest, id: "my-wiki", name: "My wiki", version: "1.2.3" },
    origin: "npm",
    spec: "@acme/orca-wiki",
    version: "1.2.3",
    integrity: INTEGRITY,
    approvedByName: "Eme",
    approvedAt: "2026-12-10T08:00:00.000Z",
  };
}

describe("AdminConnectorsPage", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<AdminConnectorsPage>;
  let element: HTMLElement;

  function setup(connectors: readonly ConnectorInfo[]) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminConnectorsPage);
    fixture.detectChanges();
    http.expectOne("/api/knowledge/connectors").flush({ connectors });
    fixture.detectChanges();
    element = hostElement(fixture);
  }

  function type(testId: string, value: string): void {
    const field = element.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-testid=${testId}]`);
    if (field === null) {
      throw new Error(`No field ${testId}`);
    }
    field.value = value;
    field.dispatchEvent(new Event("input"));
    fixture.detectChanges();
  }

  function submit(): void {
    element.querySelector<HTMLFormElement>("[data-testid=admin-connector-form]")?.dispatchEvent(new Event("submit"));
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
  });

  it("lists built-in and external connectors apart, with origin, version and the approver", () => {
    setup([confluenceInfo(), obsidianInfo(), externalInfo()]);
    expect(element.querySelectorAll("[data-testid=admin-connector]")).toHaveLength(2);
    expect(element.querySelector("[data-testid=admin-connectors-builtin]")?.textContent).toContain("Confluence");
    const row = element.querySelector("[data-testid=admin-connector-external]");
    expect(row?.textContent).toContain("My wiki");
    expect(row?.textContent).toContain("@acme/orca-wiki");
    expect(row?.textContent).toContain("1.2.3");
    expect(row?.textContent).toContain("Eme");
    expect(row?.textContent).toContain("sha512-AAAAAAAAA…");
  });

  it("revokes only after a confirmation", () => {
    setup([confluenceInfo(), externalInfo()]);
    element.querySelector<HTMLButtonElement>("[data-testid=admin-connector-revoke]")?.click();
    fixture.detectChanges();
    expect(element.textContent).toContain("fail with “not available”");
    element.querySelector<HTMLButtonElement>("[data-testid=admin-connector-revoke-confirm]")?.click();
    http.expectOne({ method: "DELETE", url: "/api/knowledge/connectors/my-wiki" }).flush(null, { status: 204, statusText: "No Content" });
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=admin-connector-external]")).toBeNull();
    expect(element.querySelector("[data-testid=admin-connectors-none]")).not.toBeNull();
  });

  it("checks the approval form like the server and sends nothing on errors", () => {
    setup([confluenceInfo()]);
    type("approve-spec", "Not A Package");
    type("approve-version", "^1.2.0");
    type("approve-manifest", "{ nope");
    submit();
    expect(element.textContent).toContain("Not a valid npm package name.");
    expect(element.textContent).toContain("Give an exact version");
    expect(element.querySelector("[data-testid=approve-manifest-error]")?.textContent).toContain("not valid JSON");
    http.expectNone("/api/knowledge/connectors/approve");
  });

  it("asks GitHub connectors for the commit and the integrity hash", () => {
    setup([confluenceInfo()]);
    element.querySelector<HTMLInputElement>("[data-testid=approve-origin-github]")?.click();
    fixture.detectChanges();
    type("approve-spec", "acme/orca-wiki");
    type("approve-version", "1.2.3");
    type("approve-manifest", MANIFEST);
    submit();
    expect(element.textContent).toContain("Give the full 40-character commit SHA.");
    expect(element.textContent).toContain("GitHub connectors need the integrity hash");
    http.expectNone("/api/knowledge/connectors/approve");
  });

  it("approves an npm package with an exact version and reloads the list", () => {
    setup([confluenceInfo()]);
    type("approve-spec", "@acme/orca-wiki");
    type("approve-version", "1.2.3");
    type("approve-integrity", INTEGRITY);
    type("approve-manifest", MANIFEST);
    submit();
    const request = http.expectOne({ method: "POST", url: "/api/knowledge/connectors/approve" });
    expect(request.request.body).toMatchObject({ origin: "npm", spec: "@acme/orca-wiki", version: "1.2.3", integrity: INTEGRITY, manifest: { id: "my-wiki" } });
    request.flush(externalInfo());
    http.expectOne("/api/knowledge/connectors").flush({ connectors: [confluenceInfo(), externalInfo()] });
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=approve-done]")?.textContent).toContain("My wiki");
    expect(element.querySelector("[data-testid=admin-connector-external]")).not.toBeNull();
  });

  it("says so when the person is not an instance admin", () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(AdminConnectorsPage);
    fixture.detectChanges();
    http.expectOne("/api/knowledge/connectors").flush({ message: "Forbidden" }, { status: 403, statusText: "Forbidden" });
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector("[data-testid=admin-connectors-forbidden]")).not.toBeNull();
  });
});
