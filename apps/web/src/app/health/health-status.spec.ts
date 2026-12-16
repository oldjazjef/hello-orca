import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { HealthStatus } from "./health-status";

describe("HealthStatus", () => {
  function setup(): { element: HTMLElement; http: HttpTestingController; stable: () => Promise<void> } {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(HealthStatus);
    const element: unknown = fixture.nativeElement;
    if (!(element instanceof HTMLElement)) {
      throw new Error("Component host is not an HTMLElement");
    }
    return {
      element,
      http: TestBed.inject(HttpTestingController),
      stable: () => fixture.whenStable(),
    };
  }

  it("shows the loading state first", async () => {
    const { element, http, stable } = setup();
    await stable();
    expect(element.textContent).toContain("Loading status");
    http.expectOne("/api/health");
  });

  it("shows server and database status", async () => {
    const { element, http, stable } = setup();
    http.expectOne("/api/health").flush({ status: "ok", details: { database: { status: "up" } } });
    await stable();
    expect(element.querySelector("[data-testid=server-status]")?.textContent).toBe("running");
    expect(element.querySelector("[data-testid=database-status]")?.textContent).toBe("connected");
  });

  it("shows an error on 503", async () => {
    const { element, http, stable } = setup();
    http.expectOne("/api/health").flush({}, { status: 503, statusText: "Service Unavailable" });
    await stable();
    expect(element.querySelector("[role=alert]")?.textContent).toContain("unreachable");
  });

  it("shows an error on an invalid response", async () => {
    const { element, http, stable } = setup();
    http.expectOne("/api/health").flush({ unerwartet: true });
    await stable();
    expect(element.querySelector("[role=alert]")).not.toBeNull();
  });
});
