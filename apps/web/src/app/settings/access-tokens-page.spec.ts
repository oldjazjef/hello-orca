import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import type { AccessToken } from "@orca/protocol";
import { AccessTokensPage } from "./access-tokens-page";

const PROJECT = { id: "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c", name: "Website", workspaceName: "Acme" };
const TOKEN: AccessToken = {
  id: "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
  name: "Laptop",
  hint: "ab12",
  scope: "read",
  allProjects: true,
  projects: [],
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: "2026-12-01T10:00:00.000Z",
};
const MCP_URL = "https://orca.example.com/api/mcp";

function elementOf(fixture: { readonly nativeElement: unknown }): HTMLElement {
  const element = fixture.nativeElement;
  if (!(element instanceof HTMLElement)) {
    throw new Error("no element");
  }
  return element;
}

describe("AccessTokensPage", () => {
  function setup() {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(AccessTokensPage);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    const element = elementOf(fixture);
    const click = (testId: string) => {
      element.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.click();
      fixture.detectChanges();
    };
    return { fixture, http, element, click };
  }

  it("creates a token for chosen projects and shows it once with the client configurations", () => {
    const { fixture, http, element, click } = setup();
    http.expectOne("/api/access-tokens").flush({ tokens: [], projects: [PROJECT], mcpUrl: MCP_URL });
    fixture.detectChanges();

    click("token-create");
    expect(element.querySelector('[data-testid="token-error"]')?.textContent).toContain("Give the token a name.");

    const name = element.querySelector<HTMLInputElement>('[data-testid="token-name"]');
    if (name !== null) {
      name.value = "Laptop";
      name.dispatchEvent(new Event("input"));
    }
    click("token-some-projects");
    click("token-project");
    click("token-create");
    const request = http.expectOne({ method: "POST", url: "/api/access-tokens" });
    expect(request.request.body).toEqual({ name: "Laptop", scope: "read", allProjects: false, projectIds: [PROJECT.id], expiresInDays: 90 });
    request.flush({ accessToken: TOKEN, token: "orca_pat_secret" });
    http.expectOne({ method: "GET", url: "/api/access-tokens" }).flush({ tokens: [TOKEN], projects: [PROJECT], mcpUrl: MCP_URL });
    fixture.detectChanges();

    expect(element.querySelector('[data-testid="token-value"]')?.textContent.trim()).toBe("orca_pat_secret");
    expect(element.textContent).toContain("Authorization: Bearer orca_pat_secret");
    click("token-done");
    expect(element.textContent).not.toContain("orca_pat_secret");
  });

  it("revokes a token after a confirmation", () => {
    const { fixture, http, element, click } = setup();
    http.expectOne("/api/access-tokens").flush({ tokens: [TOKEN], projects: [], mcpUrl: MCP_URL });
    fixture.detectChanges();
    click("token-revoke");
    click("token-revoke-confirm");
    http.expectOne({ method: "DELETE", url: `/api/access-tokens/${TOKEN.id}` }).flush({ ok: true });
    http.expectOne({ method: "GET", url: "/api/access-tokens" }).flush({ tokens: [{ ...TOKEN, revokedAt: "2026-12-02T10:00:00.000Z" }], projects: [], mcpUrl: MCP_URL });
    fixture.detectChanges();
    expect(element.textContent).toContain("Revoked");
  });
});
