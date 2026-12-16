import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { AuthState } from "../auth/auth-state";
import { WorkspaceState } from "../workspace/workspace-state";
import { HostsPage } from "./hosts-page";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const ME = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const HOSTS_URL = `/api/workspaces/${WORKSPACE_ID}/hosts`;

function host(id: string, ownerId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    workspaceId: WORKSPACE_ID,
    name: `Host ${id.slice(0, 4)}`,
    ownerId,
    ownerName: ownerId === ME ? "Ada" : "Ben",
    status: "online",
    capabilities: [{ name: "claude", version: "2.1.0" }, { name: "gpu" }],
    resources: { cpus: 4, memoryMb: 8192 },
    version: "0.0.0",
    maxRunners: 2,
    activeRunners: 0,
    lastSeenAt: "2026-12-05T10:00:00.000Z",
    logins: null,
    createdAt: "2026-12-05T09:00:00.000Z",
    ...overrides,
  };
}

const LOGINS = [
  { provider: "claude", source: "host", state: "expired", rejectedAt: "2026-12-08T15:11:00.000Z", detail: "Failed to authenticate: OAuth session expired" },
  { provider: "codex", source: "orca", state: "ok", account: "ada@example.com" },
  { provider: "github", source: "none", state: "missing" },
];
const FLOW_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function flow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: FLOW_ID,
    hostId: MINE,
    provider: "claude",
    state: "starting",
    needsCode: true,
    createdAt: "2026-12-08T15:20:00.000Z",
    updatedAt: "2026-12-08T15:20:00.000Z",
    ...overrides,
  };
}

const MINE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const THEIRS = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("HostsPage", () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: "w/:workspaceId/hosts", component: HostsPage }])],
    });
    TestBed.inject(AuthState).setUser({ id: ME, email: "ada@example.com", displayName: "Ada", isInstanceAdmin: false });
    http = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/w/${WORKSPACE_ID}/hosts`, HostsPage);
    http.expectOne(HOSTS_URL).flush({ hosts: [host(MINE, ME, { activeRunners: 2, logins: LOGINS }), host(THEIRS, OTHER, { status: "offline" })] });
    harness.detectChanges();
  });

  afterEach(() => {
    http.verify();
  });

  function query(selector: string): HTMLElement | null {
    const element: unknown = harness.routeNativeElement;
    return element instanceof HTMLElement ? element.querySelector<HTMLElement>(selector) : null;
  }

  function queryAll(selector: string): HTMLElement[] {
    const element: unknown = harness.routeNativeElement;
    return element instanceof HTMLElement ? Array.from(element.querySelectorAll<HTMLElement>(selector)) : [];
  }

  it("lists hosts with status, owner and capabilities; fully loaded hosts read «at capacity»", () => {
    const list = query("[data-testid=host-list]")?.textContent ?? "";
    expect(list).toContain("Ada");
    expect(list).toContain("Ben");
    expect(list).toContain("claude 2.1.0, gpu");
    expect(queryAll("[data-testid=host-status]").map((cell) => cell.textContent.trim())).toEqual(["at capacity", "offline"]);
  });

  it("shows management buttons for own hosts only", () => {
    const rows = queryAll("[data-testid=host-list] tbody tr");
    expect(rows[0]?.querySelectorAll("button")).toHaveLength(2); // Pause, Remove
    expect(rows[1]?.querySelectorAll("button")).toHaveLength(0);
  });

  it("shows admins the remove button for other people's hosts as well", () => {
    TestBed.inject(WorkspaceState).add({ id: WORKSPACE_ID, name: "Workspace", role: "admin" });
    harness.detectChanges();
    const rows = queryAll("[data-testid=host-list] tbody tr");
    expect(rows[1]?.querySelectorAll("button")).toHaveLength(1);
    expect(rows[1]?.querySelector("button")?.textContent).toContain("Remove");
  });

  it("explains the requirements and creates the join command, which only appears after the click", () => {
    expect(query("[data-testid=join-command]")).toBeNull();
    expect(harness.routeNativeElement?.textContent).toContain("Docker");
    expect(harness.routeNativeElement?.textContent).toContain("Agent sign-ins");
    query("[data-testid=create-token]")?.click();
    const request = http.expectOne(`${HOSTS_URL}/registration-tokens`);
    expect(request.request.method).toBe("POST");
    expect(request.request.body).toEqual({});
    request.flush({
      join: "orca-host join https://orca.example.com/hosts/join/abc",
      setup: { windows: "& (windows) setup 'https://orca.example.com/hosts/join/abc'", unix: "curl … | bash -s -- setup 'https://orca.example.com/hosts/join/abc'" },
      expiresAt: "2026-12-05T11:00:00.000Z",
    });
    harness.detectChanges();
    const input = query("[data-testid=join-command]");
    expect(input instanceof HTMLInputElement ? input.value : "").toBe("orca-host join https://orca.example.com/hosts/join/abc");
    const windows = query("[data-testid=setup-windows]");
    expect(windows instanceof HTMLInputElement ? windows.value : "").toBe("& (windows) setup 'https://orca.example.com/hosts/join/abc'");
    const unix = query("[data-testid=setup-unix]");
    expect(unix instanceof HTMLInputElement ? unix.value : "").toBe("curl … | bash -s -- setup 'https://orca.example.com/hosts/join/abc'");
    expect(harness.routeNativeElement?.textContent).toContain("Windows (PowerShell)");
  });

  it("shows the server's message when the token cannot be created", () => {
    query("[data-testid=create-token]")?.click();
    http.expectOne(`${HOSTS_URL}/registration-tokens`).flush({ message: "Not allowed." }, { status: 403, statusText: "Forbidden" });
    harness.detectChanges();
    expect(query("[data-testid=token-error]")?.textContent).toContain("Not allowed.");
  });

  it("pauses the own host", () => {
    queryAll("[data-testid=host-list] tbody tr")[0]?.querySelector("button")?.click();
    const request = http.expectOne(`${HOSTS_URL}/${MINE}`);
    expect(request.request.method).toBe("PATCH");
    expect(request.request.body).toEqual({ paused: true });
    request.flush(host(MINE, ME, { status: "paused", activeRunners: 2 }));
    harness.detectChanges();
    expect(queryAll("[data-testid=host-status]")[0]?.textContent.trim()).toBe("paused");
    expect(queryAll("[data-testid=host-list] tbody tr")[0]?.querySelector("button")?.textContent.trim()).toBe("Resume");
  });

  it("changes the runner limit and checks the range", () => {
    const input = query(`#max-${MINE}`);
    if (!(input instanceof HTMLInputElement)) {
      throw new Error("Limit field missing");
    }
    input.value = "0";
    input.dispatchEvent(new Event("change"));
    harness.detectChanges();
    expect(query("[data-testid=host-action-error]")?.textContent).toContain("between 1 and 32");
    input.value = "4";
    input.dispatchEvent(new Event("change"));
    const request = http.expectOne(`${HOSTS_URL}/${MINE}`);
    expect(request.request.body).toEqual({ maxRunners: 4 });
    request.flush(host(MINE, ME, { maxRunners: 4, activeRunners: 2 }));
    harness.detectChanges();
    expect(query("[data-testid=host-list]")?.textContent).toContain("2 / 4");
  });

  it("removes the own host", () => {
    const buttons = queryAll("[data-testid=host-list] tbody tr")[0]?.querySelectorAll("button");
    buttons?.[1]?.click();
    const request = http.expectOne(`${HOSTS_URL}/${MINE}`);
    expect(request.request.method).toBe("DELETE");
    request.flush({ ok: true });
    harness.detectChanges();
    expect(queryAll("[data-testid=host-list] tbody tr")).toHaveLength(1);
  });

  it("rejects invalid server responses (Zod) instead of showing them", () => {
    queryAll("[data-testid=host-list] tbody tr")[0]?.querySelector("button")?.click();
    http.expectOne(`${HOSTS_URL}/${MINE}`).flush({ id: "broken" });
    harness.detectChanges();
    expect(queryAll("[data-testid=host-status]")[0]?.textContent.trim()).toBe("at capacity");
  });

  describe("Agent sign-ins", () => {
    it("shows the status per provider; buttons only on the own host, without a status a hint to update", () => {
      const mine = query(`[data-testid=logins-${MINE}]`);
      expect(mine?.querySelector("[data-testid=login-claude]")?.textContent).toContain("Expired");
      expect(mine?.querySelector("[data-testid=login-claude]")?.textContent).toContain("OAuth session expired");
      expect(mine?.querySelector("[data-testid=login-codex]")?.textContent).toContain("Signed in with hello-orca · ada@example.com");
      expect(mine?.querySelector("[data-testid=login-action-codex]")?.textContent.trim()).toBe("Renew");
      expect(mine?.querySelector("[data-testid=login-action-github]")?.textContent.trim()).toBe("Sign in");
      expect(query(`[data-testid=logins-${THEIRS}]`)?.textContent).toContain("update orca-host");
    });

    it("signs in Claude through the dialog: open the link, paste the code, show the result", () => {
      query("[data-testid=login-action-claude]")?.click();
      harness.detectChanges();
      const start = http.expectOne(`${HOSTS_URL}/${MINE}/logins`);
      expect(start.request.body).toEqual({ provider: "claude" });
      start.flush(flow());
      harness.detectChanges();
      expect(query("[data-testid=login-starting]")).not.toBeNull();
    });

    it("shows link, code field and sends the code to the host", () => {
      query("[data-testid=login-action-claude]")?.click();
      harness.detectChanges();
      http.expectOne(`${HOSTS_URL}/${MINE}/logins`).flush(flow({ state: "waiting", url: "https://claude.ai/oauth/authorize?x" }));
      harness.detectChanges();
      expect(query("[data-testid=login-open]")?.getAttribute("href")).toBe("https://claude.ai/oauth/authorize?x");
      const input = query("[data-testid=login-code]");
      if (!(input instanceof HTMLInputElement)) {
        throw new Error("Code field missing");
      }
      input.value = "  abc#def  ";
      input.closest("form")?.dispatchEvent(new Event("submit"));
      const code = http.expectOne(`${HOSTS_URL}/${MINE}/logins/${FLOW_ID}/code`);
      expect(code.request.body).toEqual({ code: "abc#def" });
      code.flush(flow({ state: "succeeded", needsCode: false }));
      harness.detectChanges();
      expect(query("[data-testid=login-succeeded]")?.textContent).toContain("Claude is signed in.");
      query("[data-testid=login-close]")?.click();
      harness.detectChanges();
      expect(query("[data-testid=login-succeeded]")).toBeNull();
    });

    it("shows the device code for Codex; Cancel cancels the sign-in on the host", () => {
      query("[data-testid=login-action-codex]")?.click();
      harness.detectChanges();
      http.expectOne(`${HOSTS_URL}/${MINE}/logins`).flush(flow({ provider: "codex", needsCode: false, state: "waiting", url: "https://auth.openai.com/codex/device", userCode: "AB12-CD34E" }));
      harness.detectChanges();
      expect(query("[data-testid=login-user-code]")?.textContent).toBe("AB12-CD34E");
      expect(query("[data-testid=login-code]")).toBeNull();
      query("[data-testid=login-close]")?.click();
      const cancel = http.expectOne(`${HOSTS_URL}/${MINE}/logins/${FLOW_ID}`);
      expect(cancel.request.method).toBe("DELETE");
      cancel.flush(flow({ provider: "codex", state: "cancelled", needsCode: false }));
    });

    it("checks the sign-ins again on request, with a spinner in the button until the new state is loaded", () => {
      vi.useFakeTimers();
      try {
        const button = (): HTMLButtonElement | null => {
          const element = query(`[data-testid=logins-${MINE}] .recheck`);
          return element instanceof HTMLButtonElement ? element : null;
        };
        button()?.click();
        harness.detectChanges();
        expect(button()?.getAttribute("aria-busy")).toBe("true");
        expect(button()?.disabled).toBe(true);
        const request = http.expectOne(`${HOSTS_URL}/${MINE}/logins/recheck`);
        expect(request.request.method).toBe("POST");
        request.flush({ ok: true });
        harness.detectChanges();
        expect(button()?.getAttribute("aria-busy")).toBe("true");
        vi.advanceTimersByTime(1500);
        http.expectOne(HOSTS_URL).flush({ hosts: [host(MINE, ME, { logins: LOGINS })] });
        harness.detectChanges();
        expect(button()?.getAttribute("aria-busy")).toBe("false");
        expect(button()?.disabled).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
