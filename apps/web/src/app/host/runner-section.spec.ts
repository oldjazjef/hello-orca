import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { AuthState } from "../auth/auth-state";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { WorkspaceState } from "../workspace/workspace-state";
import { RunnerSection } from "./runner-section";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const MY_HOST = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_HOST = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const HOSTS_URL = `/api/workspaces/${WORKSPACE_ID}/hosts`;
const RUNNERS_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/runners`;

function host(id: string, ownerId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    workspaceId: WORKSPACE_ID,
    name: id === MY_HOST ? "My laptop" : "Other PC",
    ownerId,
    ownerName: ownerId === ME ? "Ada" : "Ben",
    status: "online",
    capabilities: [],
    resources: null,
    version: null,
    maxRunners: 2,
    activeRunners: 0,
    lastSeenAt: null,
    logins: null,
    createdAt: "2026-12-05T09:00:00.000Z",
    ...overrides,
  };
}

function runner(id: string, ownerId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    projectId: PROJECT_ID,
    hostId: ownerId === ME ? MY_HOST : OTHER_HOST,
    hostName: ownerId === ME ? "My laptop" : "Other PC",
    ownerId,
    ownerName: ownerId === ME ? "Ada" : "Ben",
    policy: "own_only",
    state: "running",
    error: null,
    createdAt: "2026-12-05T10:00:00.000Z",
    stoppedAt: null,
    lastHeartbeatAt: null,
    ...overrides,
  };
}

const MY_RUNNER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OTHER_RUNNER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

describe("RunnerSection", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<RunnerSection>;

  function setup(hosts: unknown[], runners: unknown[], role: "owner" | "admin" | "member" = "member"): void {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), ...fakeStreamProviders().providers] });
    TestBed.inject(WorkspaceState).add({ id: WORKSPACE_ID, name: "Workspace", role });
    TestBed.inject(AuthState).setUser({ id: ME, email: "ada@example.com", displayName: "Ada", isInstanceAdmin: false });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(RunnerSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.detectChanges();
    http.expectOne(HOSTS_URL).flush({ hosts });
    http.expectOne(RUNNERS_URL).flush({ runners });
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
  });

  function query(selector: string): HTMLElement | null {
    const element: unknown = fixture.nativeElement;
    return element instanceof HTMLElement ? element.querySelector<HTMLElement>(selector) : null;
  }

  function queryAll(selector: string): HTMLElement[] {
    const element: unknown = fixture.nativeElement;
    return element instanceof HTMLElement ? Array.from(element.querySelectorAll<HTMLElement>(selector)) : [];
  }

  it("lists runners with host, owner, state and policy; other people's policies are plain text", () => {
    setup([], [runner(MY_RUNNER, ME), runner(OTHER_RUNNER, OTHER, { policy: "everyone", state: "starting" })]);
    const rows = queryAll("[data-testid=runner-list] tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("My laptop");
    expect(rows[0]?.textContent).toContain("running");
    expect(rows[0]?.querySelector("select")).not.toBeNull();
    expect(rows[1]?.textContent).toContain("Ben");
    expect(rows[1]?.textContent).toContain("starting");
    expect(rows[1]?.textContent).toContain("everyone in the project");
    expect(rows[1]?.querySelector("select")).toBeNull();
    expect(rows[1]?.querySelector("button")).toBeNull();
  });

  it("shows admins and owners the stop button for other people's active runners too, but no policy select", () => {
    setup([], [runner(OTHER_RUNNER, OTHER, { policy: "everyone" })], "admin");
    const row = queryAll("[data-testid=runner-list] tbody tr")[0];
    expect(row?.querySelector("button")?.textContent).toContain("Stop");
    expect(row?.querySelector("select")).toBeNull();
  });

  it("offers only own, online hosts with free capacity for starting", () => {
    setup(
      [host(MY_HOST, ME), host(OTHER_HOST, OTHER), host("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", ME, { status: "offline" }), host("ffffffff-ffff-4fff-8fff-ffffffffffff", ME, { activeRunners: 2 })],
      [],
    );
    const options = queryAll("#runner-host option").map((option) => option.textContent.trim());
    expect(options).toEqual(["My laptop (0 / 2)"]);
  });

  it("explains when no host is available", () => {
    setup([host(OTHER_HOST, OTHER)], []);
    expect(query("[data-testid=no-host]")?.textContent).toContain("no available host");
    expect(query("form")).toBeNull();
  });

  it("starts a runner on the selected host", () => {
    setup([host(MY_HOST, ME)], []);
    query("form button")?.click();
    const request = http.expectOne(RUNNERS_URL);
    expect(request.request.method).toBe("POST");
    expect(request.request.body).toEqual({ hostId: MY_HOST });
    request.flush(runner(MY_RUNNER, ME, { state: "starting" }));
    fixture.detectChanges();
    expect(query("[data-testid=runner-list]")?.textContent).toContain("starting");
  });

  it("replaces the ended runner of the host when a new one starts, other hosts keep theirs", () => {
    const ended = { state: "stopped", error: "The container no longer exists on the host." };
    setup([host(MY_HOST, ME)], [runner("99999999-9999-4999-8999-999999999999", ME, ended), runner(OTHER_RUNNER, OTHER, ended)]);
    query("form button")?.click();
    http.expectOne(RUNNERS_URL).flush(runner(MY_RUNNER, ME, { state: "starting" }));
    fixture.detectChanges();
    const rows = queryAll("[data-testid=runner-list] tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("starting");
    expect(rows[1]?.textContent).toContain("Other PC");
  });

  it("shows the server's message when the start is rejected (e.g. limit)", () => {
    setup([host(MY_HOST, ME)], []);
    query("form button")?.click();
    http.expectOne(RUNNERS_URL).flush({ message: "The host has reached its limit of 2 concurrent runners." }, { status: 409, statusText: "Conflict" });
    fixture.detectChanges();
    expect(query("[data-testid=runner-error]")?.textContent).toContain("limit of 2");
  });

  it("changes the policy of the own runner", () => {
    setup([], [runner(MY_RUNNER, ME)]);
    const select = query("[data-testid=runner-list] select");
    if (!(select instanceof HTMLSelectElement)) {
      throw new Error("Policy select missing");
    }
    select.value = "approval";
    select.dispatchEvent(new Event("change"));
    const request = http.expectOne(`${RUNNERS_URL}/${MY_RUNNER}`);
    expect(request.request.method).toBe("PATCH");
    expect(request.request.body).toEqual({ policy: "approval" });
    request.flush(runner(MY_RUNNER, ME, { policy: "approval" }));
    fixture.detectChanges();
    const updated = query("[data-testid=runner-list] select");
    expect(updated instanceof HTMLSelectElement ? updated.value : "").toBe("approval");
  });

  it("stops the own runner and hides the button afterwards", () => {
    setup([], [runner(MY_RUNNER, ME)]);
    query("[data-testid=runner-list] button")?.click();
    const request = http.expectOne(`${RUNNERS_URL}/${MY_RUNNER}/stop`);
    expect(request.request.method).toBe("POST");
    request.flush(runner(MY_RUNNER, ME, { state: "stopped", stoppedAt: "2026-12-05T10:05:00.000Z" }));
    fixture.detectChanges();
    expect(query("[data-testid=runner-list]")?.textContent).toContain("stopped");
    expect(query("[data-testid=runner-list] button")).toBeNull();
  });
});
