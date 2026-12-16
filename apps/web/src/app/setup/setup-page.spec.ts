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

  /** Creates the page; the route guard would have stored the status in `AuthState` beforehand. */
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
    page.instanceForm.setValue({ instanceName: "My instance", setupToken: "" });
    page.next();
    page.adminForm.setValue({ adminDisplayName: "Ada", adminEmail: "Ada@Example.com", password: "a-long-password-123", passwordRepeat: "a-long-password-123" });
    page.next();
    page.next(); // Address: the prefilled value is enough
  }

  it("starts at step 1 and blocks Next with an empty instance name", () => {
    expect(page.step()).toBe(0);
    page.next();
    expect(page.step()).toBe(0);
    expect(page.instanceForm.controls.instanceName.errors).toEqual({ zod: "Please enter an instance name." });
  });

  it("shows error messages in the template", async () => {
    page.next();
    await fixture.whenStable();
    expect(fixture.nativeElement instanceof HTMLElement && fixture.nativeElement.querySelector("[role=alert]")?.textContent).toContain(
      "instance name",
    );
  });

  it("validates the admin account with the same rules as the server", () => {
    page.instanceForm.setValue({ instanceName: "X", setupToken: "" });
    page.next();
    expect(page.step()).toBe(1);
    page.adminForm.setValue({ adminDisplayName: "", adminEmail: "no-mail", password: "short", passwordRepeat: "other" });
    page.next();
    expect(page.step()).toBe(1);
    const { controls } = page.adminForm;
    expect(controls.adminDisplayName.invalid).toBe(true);
    expect(controls.adminEmail.errors).toEqual({ zod: "Please enter a valid email address." });
    expect(controls.password.errors).toEqual({ zod: "The password must be at least 10 characters long." });
    expect(page.adminForm.errors).toEqual({ message: "The passwords do not match." });
  });

  it("accepts a password of exactly 10 characters if both fields match", () => {
    page.instanceForm.setValue({ instanceName: "X", setupToken: "" });
    page.next();
    page.adminForm.setValue({ adminDisplayName: "Ada", adminEmail: "ada@example.com", password: "1234567890", passwordRepeat: "1234567890" });
    page.next();
    expect(page.step()).toBe(2);
  });

  it("prefills the address with the current origin and requires http(s)", () => {
    expect(page.addressForm.controls.publicUrl.value).toBe(window.location.origin);
    page.addressForm.controls.publicUrl.setValue("ftp://example.com");
    expect(page.addressForm.invalid).toBe(true);
    page.addressForm.controls.publicUrl.setValue("https://orca.example.com/");
    expect(page.addressForm.valid).toBe(true);
  });

  it("requires a workspace name and finally sends the normalized request", () => {
    fillValidSteps();
    expect(page.step()).toBe(3);
    page.finish();
    http.expectNone("/api/setup");
    expect(page.workspaceForm.invalid).toBe(true);

    page.workspaceForm.setValue({ workspaceName: " First workspace " });
    page.addressForm.setValue({ publicUrl: "https://orca.example.com/" });
    page.finish();
    const request = http.expectOne("/api/setup");
    expect(request.request.method).toBe("POST");
    expect(request.request.body).toEqual({
      instanceName: "My instance",
      adminDisplayName: "Ada",
      adminEmail: "ada@example.com",
      password: "a-long-password-123",
      publicUrl: "https://orca.example.com",
      workspaceName: "First workspace",
    });
    request.flush(user);
    expect(TestBed.inject(AuthState).user()).toEqual(user);
  });

  it("navigates to the start page after a successful setup", async () => {
    fillValidSteps();
    page.workspaceForm.setValue({ workspaceName: "WS" });
    page.finish();
    http.expectOne("/api/setup").flush(user);
    await fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe("/");
  });

  it("shows an understandable message on 409", async () => {
    fillValidSteps();
    page.workspaceForm.setValue({ workspaceName: "WS" });
    page.finish();
    http.expectOne("/api/setup").flush({}, { status: 409, statusText: "Conflict" });
    await fixture.whenStable();
    const element: unknown = fixture.nativeElement;
    expect(element instanceof HTMLElement && element.querySelector("[data-testid=setup-error]")?.textContent).toContain("already been completed");
  });

  it("can navigate back", () => {
    page.instanceForm.setValue({ instanceName: "X", setupToken: "" });
    page.next();
    page.back();
    expect(page.step()).toBe(0);
    page.back();
    expect(page.step()).toBe(0);
  });

  describe("with setup code", () => {
    beforeEach(() => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: "", children: [] }])],
      });
      http = TestBed.inject(HttpTestingController);
      create(true);
    });

    it("shows the field in the first step and requires the code", async () => {
      await fixture.whenStable();
      fixture.detectChanges();
      const element: unknown = fixture.nativeElement;
      expect(element instanceof HTMLElement && element.querySelector("#setupToken")).toBeTruthy();
      page.instanceForm.setValue({ instanceName: "X", setupToken: "  " });
      page.next();
      expect(page.step()).toBe(0);
      page.instanceForm.setValue({ instanceName: "X", setupToken: "secret-code-1234" });
      page.next();
      expect(page.step()).toBe(1);
    });

    it("sends the code along and reports a wrong code on 403", async () => {
      page.instanceForm.setValue({ instanceName: "My instance", setupToken: " secret-code-1234 " });
      page.next();
      page.adminForm.setValue({ adminDisplayName: "Ada", adminEmail: "ada@example.com", password: "a-long-password-123", passwordRepeat: "a-long-password-123" });
      page.next();
      page.next();
      page.workspaceForm.setValue({ workspaceName: "WS" });
      page.finish();
      const request = http.expectOne("/api/setup");
      expect(request.request.body).toMatchObject({ setupToken: "secret-code-1234" });
      request.flush({}, { status: 403, statusText: "Forbidden" });
      await fixture.whenStable();
      const element: unknown = fixture.nativeElement;
      expect(element instanceof HTMLElement && element.querySelector("[data-testid=setup-error]")?.textContent).toContain("setup code is incorrect");
    });
  });
});
