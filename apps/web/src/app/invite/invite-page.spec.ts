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

  it("zeigt Workspace und Registrierungsformular, wenn niemand angemeldet ist", async () => {
    await open("abc", { body: { instanceName: "Meine Instanz", workspaceName: "Team hello-orca", requiresRegistration: true } });
    expect(text()).toContain("Team hello-orca");
    expect(text()).toContain("Meine Instanz");
    expect(query("[data-testid=register-form]")).not.toBeNull();
    expect(query("a[href^='/login']")?.getAttribute("href")).toBe("/login?returnUrl=%2Finvite%2Fabc");
  });

  it("zeigt «Beitreten» statt Formular für angemeldete Benutzer und tritt bei", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "Team hello-orca", requiresRegistration: false } });
    expect(query("[data-testid=register-form]")).toBeNull();
    expect(query("button")?.textContent).toContain("Beitreten");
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

  it("zeigt bei unbekanntem Link (404) eine Fehlermeldung ohne Formular", async () => {
    await open("nix", { status: 404, body: { message: "Einladung nicht gefunden." } });
    expect(query("[data-testid=invite-state]")?.textContent).toContain("ungültig");
    expect(query("form")).toBeNull();
  });

  it("zeigt bei abgelaufenem, widerrufenem oder aufgebrauchtem Link (410) die Meldung des Servers", async () => {
    await open("alt", { status: 410, body: { message: "Diese Einladung ist abgelaufen." } });
    expect(query("[data-testid=invite-state]")?.textContent).toContain("Diese Einladung ist abgelaufen.");
    expect(query("form")).toBeNull();
  });

  it("zeigt bei Serverfehlern eine allgemeine Meldung", async () => {
    await open("abc", { status: 500, body: {} });
    expect(query("[data-testid=invite-state]")?.textContent).toContain("konnte nicht geladen werden");
  });

  it("prüft das Registrierungsformular wie der Server und sendet nichts bei Fehlern", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "W", requiresRegistration: true } });
    page.register();
    http.expectNone("/api/invitations/abc/accept");
    page.form.setValue({ displayName: "", email: "x", password: "kurz", passwordRepeat: "anders" });
    page.register();
    http.expectNone("/api/invitations/abc/accept");
    const { controls } = page.form;
    expect(controls.displayName.invalid).toBe(true);
    expect(controls.email.errors).toEqual({ zod: "Bitte eine gültige E-Mail-Adresse eingeben." });
    expect(controls.password.errors).toEqual({ zod: "Das Passwort muss mindestens 10 Zeichen lang sein." });
    expect(page.form.errors).toEqual({ message: "Die Passwörter stimmen nicht überein." });
  });

  it("registriert mit normalisierten Daten, meldet den Benutzer an und wechselt in den Workspace", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "W", requiresRegistration: true } });
    page.form.setValue({ displayName: " Nora ", email: "Nora@Example.com", password: "ein-langes-passwort", passwordRepeat: "ein-langes-passwort" });
    page.register();
    const request = http.expectOne("/api/invitations/abc/accept");
    expect(request.request.body).toEqual({ displayName: "Nora", email: "nora@example.com", password: "ein-langes-passwort" });
    request.flush(accepted);
    await vi.waitFor(() => {
      expect(TestBed.inject(Router).url).toBe(`/w/${WORKSPACE_ID}`);
    });
    expect(TestBed.inject(AuthState).user()).toEqual(user);
    http.expectOne("/api/workspaces").flush({ workspaces: [] });
  });

  it("zeigt bei bereits vergebener E-Mail (409) die Meldung des Servers und bleibt auf der Seite", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "W", requiresRegistration: true } });
    page.form.setValue({ displayName: "Nora", email: "nora@example.com", password: "ein-langes-passwort", passwordRepeat: "ein-langes-passwort" });
    page.register();
    http.expectOne("/api/invitations/abc/accept").flush({ message: "Zu dieser E-Mail-Adresse gibt es schon ein Konto." }, { status: 409, statusText: "Conflict" });
    harness.detectChanges();
    expect(query("[data-testid=invite-error]")?.textContent).toContain("gibt es schon ein Konto");
    expect(TestBed.inject(Router).url).toBe("/invite/abc");
  });

  it("wechselt bei 410 während des Beitritts zur Ungültig-Ansicht", async () => {
    const page = await open("abc", { body: { instanceName: "I", workspaceName: "W", requiresRegistration: false } });
    page.join();
    http.expectOne("/api/invitations/abc/accept").flush({ message: "Diese Einladung wurde bereits verwendet." }, { status: 410, statusText: "Gone" });
    harness.detectChanges();
    expect(query("[data-testid=invite-state]")?.textContent).toContain("bereits verwendet");
  });
});

describe("Route /invite/:token", () => {
  it("ist ohne Anmeldung erreichbar: kein Guard fragt Setup-Status oder Session ab", async () => {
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
  it("erlaubt nur Einladungsseiten dieser App", () => {
    expect(safeReturnUrl("/invite/abc_DEF-123")).toBe("/invite/abc_DEF-123");
    for (const bad of [null, "", "/", "//evil.example", "https://evil.example", "/invite/../x", "/w/1", "/invite/a/b"]) {
      expect(safeReturnUrl(bad), String(bad)).toBe("/");
    }
  });
});
