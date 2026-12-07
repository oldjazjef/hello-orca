import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { MergeSettingsSection } from "./merge-settings-section";
import { hostElement } from "../test-dom";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const SETTINGS_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/merge-settings`;
const WORKSPACE_URL = `/api/workspaces/${WORKSPACE_ID}`;

describe("MergeSettingsSection (FR-MERGE-03/04)", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<MergeSettingsSection>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(MergeSettingsSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
  });

  afterEach(() => {
    http.verify();
  });

  function flushLoad(role: "owner" | "admin" | "member"): void {
    fixture.detectChanges();
    http.expectOne(SETTINGS_URL).flush({ mergeOrder: ["assets", "game-client"], mergeMethod: "squash", membersMayMerge: false, autoMerge: false });
    http.expectOne(WORKSPACE_URL).flush({ id: WORKSPACE_ID, name: "Firma", role, members: [] });
    fixture.detectChanges();
  }

  it("zeigt das Formular für Owner und Admins und speichert Reihenfolge, Methode und Freigabe", () => {
    flushLoad("admin");
    const element = hostElement(fixture);
    const form = element.querySelector("[data-testid=merge-settings-form]");
    expect(form).not.toBeNull();
    expect(element.querySelector<HTMLInputElement>("[data-testid=merge-order-input]")?.value).toBe("assets, game-client");

    const order = element.querySelector<HTMLInputElement>("[data-testid=merge-order-input]");
    if (order !== null) {
      order.value = "game-client, assets";
      order.dispatchEvent(new Event("input"));
    }
    const members = element.querySelector<HTMLInputElement>("[data-testid=members-may-merge-input]");
    if (members !== null) {
      members.checked = true;
      members.dispatchEvent(new Event("change"));
    }
    const auto = element.querySelector<HTMLInputElement>("[data-testid=auto-merge-input]");
    expect(auto?.checked).toBe(false);
    if (auto !== null) {
      auto.checked = true;
      auto.dispatchEvent(new Event("change"));
    }
    fixture.detectChanges();
    form?.dispatchEvent(new Event("submit"));
    fixture.detectChanges();

    const request = http.expectOne({ method: "PUT", url: SETTINGS_URL });
    expect(request.request.body).toEqual({ mergeOrder: ["game-client", "assets"], mergeMethod: "squash", membersMayMerge: true, autoMerge: true });
    request.flush({ mergeOrder: ["game-client", "assets"], mergeMethod: "squash", membersMayMerge: true, autoMerge: true });
    fixture.detectChanges();
  });

  it("zeigt Mitgliedern nur den Lesestand ohne Formular", () => {
    flushLoad("member");
    expect(hostElement(fixture).querySelector("[data-testid=merge-settings-form]")).toBeNull();
    expect(hostElement(fixture).querySelector("[data-testid=merge-settings-readonly]")?.textContent).toContain("assets → game-client");
    expect(hostElement(fixture).querySelector("[data-testid=auto-merge-readonly]")?.textContent).toBe("nein");
  });

  it("meldet eine ungültige Reihenfolge ohne Anfrage", () => {
    flushLoad("owner");
    const element = hostElement(fixture);
    const order = element.querySelector<HTMLInputElement>("[data-testid=merge-order-input]");
    if (order !== null) {
      order.value = "assets, assets";
      order.dispatchEvent(new Event("input"));
    }
    fixture.detectChanges();
    element.querySelector("[data-testid=merge-settings-form]")?.dispatchEvent(new Event("submit"));
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=merge-settings-form-error]")?.textContent).toContain("nur einmal");
  });
});
