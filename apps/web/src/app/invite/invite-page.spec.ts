import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { routes } from "../app.routes";
import { AuthState } from "../auth/auth-state";
import { safeReturnUrl } from "../login/login-page";
import { InvitePage } from "./invite-page";

@Component({ selector: "orca-dummy", template: "" })
class Dummy {}

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const user = { id: "6f1d1c1e-6a52-4a49-9a31-0a9d3f2b7c11", email: "nora@example.com", displayName: "Nora", isInstanceAdmin: false };
const accepted = { user, workspaceId: WORKSPACE_ID, workspaceName: "Team hello-orca" };

describe("InvitePage", () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([
          { path: "invite/:token", component: InvitePage },
          { path: "w/:workspaceId", component: Dummy },
        ]),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
  });

  afterEach(() => {
    http.verify();
  });

  function text(): string {
    const element: unknown = harness.routeNativeElement;
    return element instanceof HTMLElement ? element.textContent : "";
  }

  function query(selector: string): HTMLElement | null {
    const element: unknown = harness.routeNativeElement;
    return element instanceof HTMLElement ? element.querySelector<HTMLElement>(selector) : null;
  }

  async function open(token: string, response: { status?: number; body: object }): Promise<InvitePage> {
    const page = await harness.navigateByUrl(`/invite/${token}`, InvitePage);
    http.expectOne(`/api/invitations/${token}`).flush(response.body, { status: response.status ?? 200, statusText: "" });
    harness.detectChanges();
    return page;
  }

  it("shows the workspace and the registration form when nobody is signed in", async () => {
    await open("abc", { body: { instanceName: "My instance", workspaceName: "Team hello-orca", requiresRegistration: true } });
    expect(text()).toContain("Team hello-orca");
    expect(text()).toContain("My instance");
    expect(query("[data-testid=register-form]")).not.toBeNull();
    expect(query("a[href^='/login']")?.getAttribute("href")).toBe("/login?returnUrl=%2Finvite%2Fabc");
  });

  it("shows \"Join\" instead of the form for signed-in users and joins", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "Team hello-orca", requiresRegistration: false } });
    expect(query("[data-testid=register-form]")).toBeNull();
    expect(query("button")?.textContent).toContain("Join");
    page.join();
    const request = http.expectOne("/api/invitations/abc/accept");
    expect(request.request.method).toBe("POST");
    expect(request.request.body).toEqual({});
    request.flush(accepted);
    await vi.waitFor(() => {
      expect(TestBed.inject(Router).url).toBe(`/w/${WORKSPACE_ID}`);
    });
    http.expectOne("/api/workspaces").flush({ workspaces: [] });
  });

  it("shows an error message without a form for an unknown link (404)", async () => {
    await open("nix", { status: 404, body: { message: "Invitation not found." } });
    expect(query("[data-testid=invite-state]")?.textContent).toContain("invalid");
    expect(query("form")).toBeNull();
  });

  it("shows the server message for an expired, revoked or used-up link (410)", async () => {
    await open("alt", { status: 410, body: { message: "This invitation has expired." } });
    expect(query("[data-testid=invite-state]")?.textContent).toContain("This invitation has expired.");
    expect(query("form")).toBeNull();
  });

  it("shows a general message on server errors", async () => {
    await open("abc", { status: 500, body: {} });
    expect(query("[data-testid=invite-state]")?.textContent).toContain("could not be loaded");
  });

  it("validates the registration form like the server and sends nothing on errors", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "W", requiresRegistration: true } });
    page.register();
    http.expectNone("/api/invitations/abc/accept");
    page.form.setValue({ displayName: "", email: "x", password: "short", passwordRepeat: "other" });
    page.register();
    http.expectNone("/api/invitations/abc/accept");
    const { controls } = page.form;
    expect(controls.displayName.invalid).toBe(true);
    expect(controls.email.errors).toEqual({ zod: "Please enter a valid email address." });
    expect(controls.password.errors).toEqual({ zod: "The password must be at least 10 characters long." });
    expect(page.form.errors).toEqual({ message: "The passwords do not match." });
  });

  it("registers with normalized data, signs the user in and switches to the workspace", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "W", requiresRegistration: true } });
    page.form.setValue({ displayName: " Nora ", email: "Nora@Example.com", password: "a-long-password-123", passwordRepeat: "a-long-password-123" });
    page.register();
    const request = http.expectOne("/api/invitations/abc/accept");
    expect(request.request.body).toEqual({ displayName: "Nora", email: "nora@example.com", password: "a-long-password-123" });
    request.flush(accepted);
    await vi.waitFor(() => {
      expect(TestBed.inject(Router).url).toBe(`/w/${WORKSPACE_ID}`);
    });
    expect(TestBed.inject(AuthState).user()).toEqual(user);
    http.expectOne("/api/workspaces").flush({ workspaces: [] });
  });

  it("shows the server message for an email already in use (409) and stays on the page", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "W", requiresRegistration: true } });
    page.form.setValue({ displayName: "Nora", email: "nora@example.com", password: "a-long-password-123", passwordRepeat: "a-long-password-123" });
    page.register();
    http.expectOne("/api/invitations/abc/accept").flush({ message: "An account already exists for this email address." }, { status: 409, statusText: "Conflict" });
    harness.detectChanges();
    expect(query("[data-testid=invite-error]")?.textContent).toContain("account already exists");
    expect(TestBed.inject(Router).url).toBe("/invite/abc");
  });

  it("switches to the invalid view on 410 while joining", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "W", requiresRegistration: false } });
    page.join();
    http.expectOne("/api/invitations/abc/accept").flush({ message: "This invitation has already been used." }, { status: 410, statusText: "Gone" });
    harness.detectChanges();
    expect(query("[data-testid=invite-state]")?.textContent).toContain("already been used");
  });
});

describe("Route /invite/:token", () => {
  it("is reachable without signing in: no guard asks for setup status or session", async () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter(routes)] });
    const http = TestBed.inject(HttpTestingController);
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl("/invite/abc");
    http.expectOne("/api/invitations/abc").flush({ instanceName: "I", workspaceName: "W", requiresRegistration: true });
    expect(TestBed.inject(Router).url).toBe("/invite/abc");
    http.verify();
  });
});

describe("safeReturnUrl", () => {
  it("only allows invitation pages of this app", () => {
    expect(safeReturnUrl("/invite/abc_DEF-123")).toBe("/invite/abc_DEF-123");
    for (const bad of [null, "", "/", "//evil.example", "https://evil.example", "/invite/../x", "/w/1", "/invite/a/b"]) {
      expect(safeReturnUrl(bad), String(bad)).toBe("/");
    }
  });
});
