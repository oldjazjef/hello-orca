import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { AuthState } from "../auth/auth-state";
import { SetupPage } from "./setup-page";

const user = { id: "6f1d1c1e-6a52-4a49-9a31-0a9d3f2b7c11", email: "ada@example.com", displayName: "Ada", isInstanceAdmin: true };

describe("SetupPage", () => {
  let fixture: ComponentFixture<SetupPage>;
  let page: SetupPage;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: "", children: [] }])],
    });
    http = TestBed.inject(HttpTestingController);
    create(false);
  });

  /** Erzeugt die Seite; der Route-Guard hätte den Status zuvor in `AuthState` abgelegt. */
  function create(setupTokenRequired: boolean): void {
    if (setupTokenRequired) {
      TestBed.inject(AuthState).resolve().subscribe();
      http.expectOne("/api/setup/status").flush({ setupRequired: true, setupTokenRequired });
    }
    fixture = TestBed.createComponent(SetupPage);
    page = fixture.componentInstance;
  }

  afterEach(() => {
    http.verify();
  });

  function fillValidSteps(): void {
    page.instanceForm.setValue({ instanceName: "Meine Instanz", setupToken: "" });
    page.next();
    page.adminForm.setValue({ adminDisplayName: "Ada", adminEmail: "Ada@Example.com", password: "ein-langes-passwort", passwordRepeat: "ein-langes-passwort" });
    page.next();
    page.next(); // Adresse: Vorbelegung genügt
  }

  it("beginnt bei Schritt 1 und blockiert Weiter mit leerem Instanz-Namen", () => {
    expect(page.step()).toBe(0);
    page.next();
    expect(page.step()).toBe(0);
    expect(page.instanceForm.controls.instanceName.errors).toEqual({ zod: "Bitte einen Instanz-Namen eingeben." });
  });

  it("zeigt Fehlermeldungen im Template an", async () => {
    page.next();
    await fixture.whenStable();
    expect(fixture.nativeElement instanceof HTMLElement && fixture.nativeElement.querySelector("[role=alert]")?.textContent).toContain(
      "Instanz-Namen",
    );
  });

  it("prüft das Admin-Konto mit denselben Regeln wie der Server", () => {
    page.instanceForm.setValue({ instanceName: "X", setupToken: "" });
    page.next();
    expect(page.step()).toBe(1);
    page.adminForm.setValue({ adminDisplayName: "", adminEmail: "keine-mail", password: "kurz", passwordRepeat: "anders" });
    page.next();
    expect(page.step()).toBe(1);
    const { controls } = page.adminForm;
    expect(controls.adminDisplayName.invalid).toBe(true);
    expect(controls.adminEmail.errors).toEqual({ zod: "Bitte eine gültige E-Mail-Adresse eingeben." });
    expect(controls.password.errors).toEqual({ zod: "Das Passwort muss mindestens 10 Zeichen lang sein." });
    expect(page.adminForm.errors).toEqual({ message: "Die Passwörter stimmen nicht überein." });
  });

  it("akzeptiert ein Passwort mit genau 10 Zeichen, wenn beide Felder übereinstimmen", () => {
    page.instanceForm.setValue({ instanceName: "X", setupToken: "" });
    page.next();
    page.adminForm.setValue({ adminDisplayName: "Ada", adminEmail: "ada@example.com", password: "1234567890", passwordRepeat: "1234567890" });
    page.next();
    expect(page.step()).toBe(2);
  });

  it("füllt die Adresse mit dem aktuellen Origin vor und verlangt http(s)", () => {
    expect(page.addressForm.controls.publicUrl.value).toBe(window.location.origin);
    page.addressForm.controls.publicUrl.setValue("ftp://example.com");
    expect(page.addressForm.invalid).toBe(true);
    page.addressForm.controls.publicUrl.setValue("https://orca.example.com/");
    expect(page.addressForm.valid).toBe(true);
  });

  it("verlangt einen Workspace-Namen und sendet am Ende die normalisierte Anfrage", () => {
    fillValidSteps();
    expect(page.step()).toBe(3);
    page.finish();
    http.expectNone("/api/setup");
    expect(page.workspaceForm.invalid).toBe(true);

    page.workspaceForm.setValue({ workspaceName: " Erster Workspace " });
    page.addressForm.setValue({ publicUrl: "https://orca.example.com/" });
    page.finish();
    const request = http.expectOne("/api/setup");
    expect(request.request.method).toBe("POST");
    expect(request.request.body).toEqual({
      instanceName: "Meine Instanz",
      adminDisplayName: "Ada",
      adminEmail: "ada@example.com",
      password: "ein-langes-passwort",
      publicUrl: "https://orca.example.com",
      workspaceName: "Erster Workspace",
    });
    request.flush(user);
    expect(TestBed.inject(AuthState).user()).toEqual(user);
  });

  it("navigiert nach erfolgreichem Setup zur Startseite", async () => {
    fillValidSteps();
    page.workspaceForm.setValue({ workspaceName: "WS" });
    page.finish();
    http.expectOne("/api/setup").flush(user);
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe("/");
  });

  it("zeigt bei 409 eine verständliche Meldung", async () => {
    fillValidSteps();
    page.workspaceForm.setValue({ workspaceName: "WS" });
    page.finish();
    http.expectOne("/api/setup").flush({}, { status: 409, statusText: "Conflict" });
    await fixture.whenStable();
    const element: unknown = fixture.nativeElement;
    expect(element instanceof HTMLElement && element.querySelector("[data-testid=setup-error]")?.textContent).toContain("bereits abgeschlossen");
  });

  it("kann zurück navigieren", () => {
    page.instanceForm.setValue({ instanceName: "X", setupToken: "" });
    page.next();
    page.back();
    expect(page.step()).toBe(0);
    page.back();
    expect(page.step()).toBe(0);
  });

  describe("mit Setup-Code", () => {
    beforeEach(() => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: "", children: [] }])],
      });
      http = TestBed.inject(HttpTestingController);
      create(true);
    });

    it("zeigt das Feld im ersten Schritt und verlangt den Code", async () => {
      await fixture.whenStable();
      fixture.detectChanges();
      const element: unknown = fixture.nativeElement;
      expect(element instanceof HTMLElement && element.querySelector("#setupToken")).toBeTruthy();
      page.instanceForm.setValue({ instanceName: "X", setupToken: "  " });
      page.next();
      expect(page.step()).toBe(0);
      page.instanceForm.setValue({ instanceName: "X", setupToken: "geheimer-code-1234" });
      page.next();
      expect(page.step()).toBe(1);
    });

    it("sendet den Code mit und meldet bei 403 einen falschen Code", async () => {
      page.instanceForm.setValue({ instanceName: "Meine Instanz", setupToken: " geheimer-code-1234 " });
      page.next();
      page.adminForm.setValue({ adminDisplayName: "Ada", adminEmail: "ada@example.com", password: "ein-langes-passwort", passwordRepeat: "ein-langes-passwort" });
      page.next();
      page.next();
      page.workspaceForm.setValue({ workspaceName: "WS" });
      page.finish();
      const request = http.expectOne("/api/setup");
      expect(request.request.body).toMatchObject({ setupToken: "geheimer-code-1234" });
      request.flush({}, { status: 403, statusText: "Forbidden" });
      await fixture.whenStable();
      const element: unknown = fixture.nativeElement;
      expect(element instanceof HTMLElement && element.querySelector("[data-testid=setup-error]")?.textContent).toContain("Setup-Code stimmt nicht");
    });
  });
});
