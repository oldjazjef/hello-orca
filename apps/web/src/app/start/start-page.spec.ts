import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import type { Mock } from "vitest";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { AuthState } from "../auth/auth-state";
import { hostElement } from "../test-dom";
import { WorkspaceState } from "../workspace/workspace-state";
import { StartPage } from "./start-page";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const OTHER_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b02";

function setup(): { navigate: Mock<Router["navigate"]>; state: WorkspaceState } {
  localStorage.clear();
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])] });
  TestBed.inject(AuthState).setUser({ id: "11111111-1111-4111-8111-111111111111", email: "ada@example.com", displayName: "Ada Lovelace", isInstanceAdmin: false });
  const router = TestBed.inject(Router);
  const navigate = vi.fn<Router["navigate"]>().mockResolvedValue(true);
  vi.spyOn(router, "navigate").mockImplementation(navigate);
  return { navigate, state: TestBed.inject(WorkspaceState) };
}

describe("StartPage", () => {
  it("leitet in den ersten Workspace, wenn es keinen zuletzt verwendeten gibt", () => {
    const { navigate, state } = setup();
    const fixture = TestBed.createComponent(StartPage);
    fixture.detectChanges();
    state.load();
    TestBed.inject(HttpTestingController).expectOne("/api/workspaces").flush({
      workspaces: [
        { id: WORKSPACE_ID, name: "Studio", role: "owner" },
        { id: OTHER_ID, name: "Zweiter", role: "member" },
      ],
    });
    fixture.detectChanges();
    expect(navigate).toHaveBeenCalledWith(["/w", WORKSPACE_ID], { replaceUrl: true });
  });

  it("leitet in den zuletzt verwendeten Workspace", () => {
    const { navigate, state } = setup();
    state.rememberWorkspace(OTHER_ID);
    const fixture = TestBed.createComponent(StartPage);
    fixture.detectChanges();
    state.load();
    TestBed.inject(HttpTestingController).expectOne("/api/workspaces").flush({
      workspaces: [
        { id: WORKSPACE_ID, name: "Studio", role: "owner" },
        { id: OTHER_ID, name: "Zweiter", role: "member" },
      ],
    });
    fixture.detectChanges();
    expect(navigate).toHaveBeenCalledWith(["/w", OTHER_ID], { replaceUrl: true });
  });

  it("zeigt ohne Workspace einen leeren Zustand mit «Workspace erstellen»", () => {
    const { navigate, state } = setup();
    const fixture = TestBed.createComponent(StartPage);
    fixture.detectChanges();
    state.load();
    TestBed.inject(HttpTestingController).expectOne("/api/workspaces").flush({ workspaces: [] });
    fixture.detectChanges();
    const host = hostElement(fixture);
    expect(navigate).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Willkommen bei hello-orca, Ada");
    host.querySelector<HTMLButtonElement>("[data-testid=empty-create-workspace]")?.click();
    fixture.detectChanges();
    expect(host.querySelector("[role=dialog]")).not.toBeNull();
  });
});
