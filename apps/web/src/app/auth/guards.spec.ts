import { HttpClient, provideHttpClient, withInterceptors } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { authenticatedGuard, loginGuard, setupGuard } from "./guards";
import { unauthorizedInterceptor } from "./unauthorized.interceptor";

@Component({ selector: "orca-dummy", template: "" })
class Dummy {}

const user = { id: "6f1d1c1e-6a52-4a49-9a31-0a9d3f2b7c11", email: "ada@example.com", displayName: "Ada", isInstanceAdmin: true };

describe("Route-Guards", () => {
  let router: Router;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([unauthorizedInterceptor])),
        provideHttpClientTesting(),
        provideRouter([
          { path: "", pathMatch: "full", component: Dummy, canActivate: [authenticatedGuard] },
          { path: "setup", component: Dummy, canActivate: [setupGuard] },
          { path: "login", component: Dummy, canActivate: [loginGuard] },
        ]),
      ],
    });
    router = TestBed.inject(Router);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
  });

  /**
   * Startet die Navigation und beantwortet die erwarteten Requests der Reihe nach.
   * Bei einer Umleitung läuft der Guard der Zielseite erneut und fragt noch einmal an.
   */
  async function navigate(url: string, answers: readonly { url: string; status?: number; body?: unknown }[]): Promise<string> {
    const navigation = router.navigateByUrl(url);
    for (const answer of answers) {
      await vi.waitFor(() => {
        http.expectOne(answer.url).flush(answer.body ?? {}, { status: answer.status ?? 200, statusText: "" });
      });
    }
    await navigation;
    return router.url;
  }

  const setupRequired = { url: "/api/setup/status", body: { setupRequired: true, setupTokenRequired: false } };
  const unauthorized = { url: "/api/auth/me", status: 401 };
  const loggedIn = { url: "/api/auth/me", body: user };
  const setupDone = { url: "/api/setup/status", body: { setupRequired: false, setupTokenRequired: false } };

  it("leitet von der Startseite zu /setup, solange die Einrichtung offen ist", async () => {
    expect(await navigate("/", [setupRequired, setupRequired])).toBe("/setup");
  });

  it("leitet ohne Session von der Startseite zu /login", async () => {
    expect(await navigate("/", [setupDone, unauthorized, unauthorized])).toBe("/login");
  });

  it("lässt angemeldete Benutzer auf die Startseite", async () => {
    expect(await navigate("/", [setupDone, loggedIn])).toBe("/");
  });

  it("schickt angemeldete Benutzer von /login und /setup zur Startseite", async () => {
    expect(await navigate("/login", [setupDone, loggedIn])).toBe("/");
    // Der Benutzer ist jetzt im Speicher: keine weiteren Requests nötig.
    expect(await navigate("/setup", [])).toBe("/");
  });

  it("zeigt /login, wenn niemand angemeldet ist", async () => {
    expect(await navigate("/login", [setupDone, unauthorized])).toBe("/login");
  });

  it("schickt /login zu /setup, solange die Einrichtung offen ist", async () => {
    expect(await navigate("/login", [setupRequired, setupRequired])).toBe("/setup");
  });

  it("zeigt /setup, solange die Einrichtung offen ist", async () => {
    expect(await navigate("/setup", [setupRequired])).toBe("/setup");
  });

  it("schickt /setup nach abgeschlossener Einrichtung zu /login", async () => {
    expect(await navigate("/setup", [setupDone, unauthorized, unauthorized])).toBe("/login");
  });

  it("merkt sich den abgeschlossenen Setup-Status", async () => {
    await navigate("/login", [setupDone, unauthorized]);
    // Zweite Navigation: nur noch /api/auth/me, kein erneuter Setup-Status-Request.
    expect(await navigate("/", [unauthorized])).toBe("/login");
  });
});

describe("unauthorizedInterceptor", () => {
  it("leitet bei 401 einer geschützten Anfrage zu /login", async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([unauthorizedInterceptor])),
        provideHttpClientTesting(),
        provideRouter([
          { path: "", component: Dummy },
          { path: "login", component: Dummy },
        ]),
      ],
    });
    const router = TestBed.inject(Router);
    await router.navigateByUrl("/");
    const http = TestBed.inject(HttpTestingController);
    const errors: unknown[] = [];
    TestBed.inject(HttpClient).get("/api/workspaces").subscribe({ error: (e: unknown) => errors.push(e) });
    http.expectOne("/api/workspaces").flush({}, { status: 401, statusText: "Unauthorized" });
    await vi.waitFor(() => {
      expect(router.url).toBe("/login");
    });
    expect(errors).toHaveLength(1);
  });

  it("lässt 401 beim Login unangetastet (falsches Passwort)", async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([unauthorizedInterceptor])),
        provideHttpClientTesting(),
        provideRouter([{ path: "", component: Dummy }, { path: "login", component: Dummy }]),
      ],
    });
    const router = TestBed.inject(Router);
    await router.navigateByUrl("/");
    const http = TestBed.inject(HttpTestingController);
    TestBed.inject(HttpClient).post("/api/auth/login", {}).subscribe({ error: () => undefined });
    http.expectOne("/api/auth/login").flush({}, { status: 401, statusText: "Unauthorized" });
    await Promise.resolve();
    expect(router.url).toBe("/");
  });
});
