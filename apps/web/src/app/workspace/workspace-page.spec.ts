import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { AuthState } from "../auth/auth-state";
import { ChatActivityStore } from "../chat/chat-activity";
import { greeting, WorkspacePage } from "./workspace-page";

const WS = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const ME = "11111111-1111-4111-8111-111111111111";

describe("greeting", () => {
  it("adapts to the time of day", () => {
    expect([greeting(8), greeting(13), greeting(20)]).toEqual(["Good morning", "Good afternoon", "Good evening"]);
  });
});

describe("WorkspacePage (overview)", () => {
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
      projects: [{ id: "33333333-3333-4333-8333-333333333333", workspaceId: WS, name: "Game", description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null, remoteWorkAllowed: true }],
    });
    http.expectOne(`/api/workspaces/${WS}/hosts`).flush({ hosts: [] });
    harness.detectChanges();
    const element: unknown = harness.routeNativeElement;
    if (!(element instanceof HTMLElement)) {
      throw new Error("No element");
    }
    root = element;
  });

  afterEach(() => {
    http.verify();
  });

  it("shows greeting, key figures and project cards", () => {
    expect(root.querySelector("[data-testid=page-title]")?.textContent).toContain("Ada");
    expect(root.querySelector("[data-testid=workspace-name]")?.textContent).toBe("Studio");
    expect(root.querySelector("[data-testid=kpi-projects]")?.textContent).toBe("1");
    expect(root.querySelector("[data-testid=kpi-members]")?.textContent).toBe("1");
    expect(root.querySelector("[data-testid=kpi-hosts]")?.textContent).toBe("0 / 0");
    expect(root.querySelectorAll("[data-testid=project-list] a")).toHaveLength(1);
  });

  it("opens the create-project dialog instead of a form at the bottom of the page", () => {
    expect(root.querySelector("[role=dialog]")).toBeNull();
    root.querySelector<HTMLButtonElement>("[data-testid=add-project-card]")?.click();
    harness.detectChanges();
    expect(root.querySelector("[role=dialog]")).not.toBeNull();
  });

  it("shows per project whether something runs or waits on you", () => {
    expect(root.querySelector("[data-testid=project-status-attention]")).toBeNull();
    expect(root.querySelector("[data-testid=project-status-working]")).toBeNull();
    const projectId = "33333333-3333-4333-8333-333333333333";
    TestBed.inject(ChatActivityStore).raw.set([
      { projectId, chatId: null, state: "attention", reasons: ["approval"], working: true },
      { projectId, chatId: "44444444-4444-4444-8444-444444444444", state: "attention", reasons: ["question"], working: false },
    ]);
    harness.detectChanges();
    expect(root.querySelector("[data-testid=project-status-attention]")?.textContent).toBe("Waiting on you · Question, Approval");
    expect(root.querySelector("[data-testid=project-status-working]")?.textContent).toBe("Running");
    expect(root.querySelector("[data-testid=project-card]")?.classList).toContain("project-card--attention");
  });

});
