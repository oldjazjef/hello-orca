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
    name: id === MY_HOST ? "Mein Laptop" : "Fremder PC",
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
    hostName: ownerId === ME ? "Mein Laptop" : "Fremder PC",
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

  it("listet Runner mit Host, Besitzer, Zustand und Policy; fremde Policies sind nur Text", () => {
    setup([], [runner(MY_RUNNER, ME), runner(OTHER_RUNNER, OTHER, { policy: "everyone", state: "starting" })]);
    const rows = queryAll("[data-testid=runner-list] tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Mein Laptop");
    expect(rows[0]?.textContent).toContain("läuft");
    expect(rows[0]?.querySelector("select")).not.toBeNull();
    expect(rows[1]?.textContent).toContain("Ben");
    expect(rows[1]?.textContent).toContain("startet");
    expect(rows[1]?.textContent).toContain("alle im Projekt");
    expect(rows[1]?.querySelector("select")).toBeNull();
    expect(rows[1]?.querySelector("button")).toBeNull();
  });

  it("zeigt Admins und Owners den Stoppen-Knopf auch für fremde aktive Runner, aber keine Policy-Auswahl", () => {
    setup([], [runner(OTHER_RUNNER, OTHER, { policy: "everyone" })], "admin");
    const row = queryAll("[data-testid=runner-list] tbody tr")[0];
    expect(row?.querySelector("button")?.textContent).toContain("Stoppen");
    expect(row?.querySelector("select")).toBeNull();
  });

  it("bietet nur eigene, online verbundene Hosts mit freiem Platz zum Hochfahren an", () => {
    setup(
      [host(MY_HOST, ME), host(OTHER_HOST, OTHER), host("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", ME, { status: "offline" }), host("ffffffff-ffff-4fff-8fff-ffffffffffff", ME, { activeRunners: 2 })],
      [],
    );
    const options = queryAll("#runner-host option").map((option) => option.textContent.trim());
    expect(options).toEqual(["Mein Laptop (0 / 2)"]);
  });

  it("erklärt, wenn kein Host verfügbar ist", () => {
    setup([host(OTHER_HOST, OTHER)], []);
    expect(query("[data-testid=no-host]")?.textContent).toContain("keinen verfügbaren Host");
    expect(query("form")).toBeNull();
  });

  it("fährt einen Runner auf dem gewählten Host hoch", () => {
    setup([host(MY_HOST, ME)], []);
    query("form button")?.click();
    const request = http.expectOne(RUNNERS_URL);
    expect(request.request.method).toBe("POST");
    expect(request.request.body).toEqual({ hostId: MY_HOST });
    request.flush(runner(MY_RUNNER, ME, { state: "starting" }));
    fixture.detectChanges();
    expect(query("[data-testid=runner-list]")?.textContent).toContain("startet");
  });

  it("zeigt die Meldung des Servers, wenn der Start abgelehnt wird (z. B. Limit)", () => {
    setup([host(MY_HOST, ME)], []);
    query("form button")?.click();
    http.expectOne(RUNNERS_URL).flush({ message: "Der Host hat sein Limit von 2 gleichzeitigen Runnern erreicht." }, { status: 409, statusText: "Conflict" });
    fixture.detectChanges();
    expect(query("[data-testid=runner-error]")?.textContent).toContain("Limit von 2");
  });

  it("ändert die Policy des eigenen Runners", () => {
    setup([], [runner(MY_RUNNER, ME)]);
    const select = query("[data-testid=runner-list] select");
    if (!(select instanceof HTMLSelectElement)) {
      throw new Error("Policy-Auswahl fehlt");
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

  it("stoppt den eigenen Runner und blendet den Knopf danach aus", () => {
    setup([], [runner(MY_RUNNER, ME)]);
    query("[data-testid=runner-list] button")?.click();
    const request = http.expectOne(`${RUNNERS_URL}/${MY_RUNNER}/stop`);
    expect(request.request.method).toBe("POST");
    request.flush(runner(MY_RUNNER, ME, { state: "stopped", stoppedAt: "2026-12-05T10:05:00.000Z" }));
    fixture.detectChanges();
    expect(query("[data-testid=runner-list]")?.textContent).toContain("gestoppt");
    expect(query("[data-testid=runner-list] button")).toBeNull();
  });
});
