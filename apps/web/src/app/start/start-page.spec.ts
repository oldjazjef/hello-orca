import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { AuthState } from "../auth/auth-state";
import { hostElement } from "../test-dom";
import { StartPage } from "./start-page";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";

describe("StartPage (Workspace-Liste)", () => {
  it("zeigt Name und Rolle mit Leerzeichen dazwischen: «Studio (Owner)»", () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(StartPage);
    fixture.detectChanges();
    http.expectOne("/api/workspaces").flush({ workspaces: [{ id: WORKSPACE_ID, name: "Studio", role: "owner" }] });
    fixture.detectChanges();

    const list = hostElement(fixture).querySelector("[data-testid=workspace-list]");
    expect(list?.textContent.replace(/\s+/g, " ").trim()).toBe("Studio (Owner)");
    expect(list?.textContent).not.toContain("Studio(Owner)");
  });
});

describe("StartPage (Admin-Link)", () => {
  function render(isInstanceAdmin: boolean): HTMLElement {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
    TestBed.inject(AuthState).setUser({ id: "11111111-1111-4111-8111-111111111111", email: "ada@example.com", displayName: "Ada", isInstanceAdmin });
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(StartPage);
    fixture.detectChanges();
    http.expectOne("/api/workspaces").flush({ workspaces: [] });
    fixture.detectChanges();
    return hostElement(fixture);
  }

  it("verlinkt den Server-Status nur für Instanz-Admins", () => {
    expect(render(true).querySelector("[data-testid=admin-link]")?.getAttribute("href")).toBe("/admin");
  });

  it("zeigt den Link Nicht-Admins nicht", () => {
    expect(render(false).querySelector("[data-testid=admin-link]")).toBeNull();
  });
});
