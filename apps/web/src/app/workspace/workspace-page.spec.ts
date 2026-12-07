import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { AuthState } from "../auth/auth-state";
import { greeting, WorkspacePage } from "./workspace-page";

const WS = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const ME = "11111111-1111-4111-8111-111111111111";

describe("greeting", () => {
  it("passt sich der Tageszeit an", () => {
    expect([greeting(8), greeting(13), greeting(20)]).toEqual(["Guten Morgen", "Guten Tag", "Guten Abend"]);
  });
});

describe("WorkspacePage (Übersicht)", () => {
  let http: HttpTestingController;
  let root: HTMLElement;
  let harness: RouterTestingHarness;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: "w/:workspaceId", component: WorkspacePage }])],
    });
    TestBed.inject(AuthState).setUser({ id: ME, email: "ada@example.com", displayName: "Ada Lovelace", isInstanceAdmin: false });
    http = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/w/${WS}`);
    http.expectOne(`/api/workspaces/${WS}`).flush({
      id: WS,
      name: "Studio",
      role: "member",
      members: [{ userId: ME, email: "ada@example.com", displayName: "Ada Lovelace", handle: "ada", role: "member" }],
    });
    http.expectOne(`/api/workspaces/${WS}/projects`).flush({
      projects: [{ id: "33333333-3333-4333-8333-333333333333", workspaceId: WS, name: "Spiel", description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null }],
    });
    http.expectOne(`/api/workspaces/${WS}/hosts`).flush({ hosts: [] });
    harness.detectChanges();
    const element: unknown = harness.routeNativeElement;
    if (!(element instanceof HTMLElement)) {
      throw new Error("Kein Element");
    }
    root = element;
  });

  afterEach(() => {
    http.verify();
  });

  it("zeigt Begrüssung, Kennzahlen und Projektkarten", () => {
    expect(root.querySelector("[data-testid=page-title]")?.textContent).toContain("Ada");
    expect(root.querySelector("[data-testid=workspace-name]")?.textContent).toBe("Studio");
    expect(root.querySelector("[data-testid=kpi-projects]")?.textContent).toBe("1");
    expect(root.querySelector("[data-testid=kpi-members]")?.textContent).toBe("1");
    expect(root.querySelector("[data-testid=kpi-hosts]")?.textContent).toBe("0 / 0");
    expect(root.querySelectorAll("[data-testid=project-list] a")).toHaveLength(1);
  });

  it("öffnet «Projekt anlegen» als Dialog statt eines Formulars am Seitenende", () => {
    expect(root.querySelector("[role=dialog]")).toBeNull();
    root.querySelector<HTMLButtonElement>("[data-testid=add-project-card]")?.click();
    harness.detectChanges();
    expect(root.querySelector("[role=dialog]")).not.toBeNull();
  });

  it("zeigt Mitgliedern keine Team-Vorlagen", () => {
    expect(root.querySelector("orca-team-templates")).toBeNull();
  });
});
