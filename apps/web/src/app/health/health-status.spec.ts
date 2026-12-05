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
      throw new Error("Komponenten-Host ist kein HTMLElement");
    }
    return {
      element,
      http: TestBed.inject(HttpTestingController),
      stable: () => fixture.whenStable(),
    };
  }

  it("zeigt zuerst den Ladezustand", async () => {
    const { element, http, stable } = setup();
    await stable();
    expect(element.textContent).toContain("Status wird geladen");
    http.expectOne("/api/health");
  });

  it("zeigt Server- und Datenbankstatus", async () => {
    const { element, http, stable } = setup();
    http.expectOne("/api/health").flush({ status: "ok", details: { database: { status: "up" } } });
    await stable();
    expect(element.querySelector("[data-testid=server-status]")?.textContent).toBe("läuft");
    expect(element.querySelector("[data-testid=database-status]")?.textContent).toBe("verbunden");
  });

  it("zeigt einen Fehler bei 503", async () => {
    const { element, http, stable } = setup();
    http.expectOne("/api/health").flush({}, { status: 503, statusText: "Service Unavailable" });
    await stable();
    expect(element.querySelector("[role=alert]")?.textContent).toContain("nicht erreichbar");
  });

  it("zeigt einen Fehler bei ungültiger Antwort", async () => {
    const { element, http, stable } = setup();
    http.expectOne("/api/health").flush({ unerwartet: true });
    await stable();
    expect(element.querySelector("[role=alert]")).not.toBeNull();
  });
});
